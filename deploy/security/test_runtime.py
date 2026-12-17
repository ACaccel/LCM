"""Collector tests: temporary files only, no host writes or network."""
import base64
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import socketserver
import stat
import struct
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('security_runtime', Path(__file__).with_name('runtime.py'))
runtime = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runtime)


HELPER = '/usr/local/libexec/lcm-deploy-helper'
UNSET = 4294967295


def kernel_string(value):
    """An untrusted string as the kernel logs it: quoted when every byte is
    printable ASCII other than a quote, upper-case hex otherwise."""
    data = value.encode()
    if data and all(0x21 <= b <= 0x7e and b != 0x22 for b in data):
        return '"{}"'.format(value)
    return data.hex().upper()


def syscall(when, serial, key, auid=1000, comm='vi', exe='/usr/bin/vim.basic', enriched='', uid=0, euid=0,
            encode=False):
    """A SYSCALL record in the field order auditd writes. comm and exe are
    written quoted as given, or in the kernel's encoding with encode."""
    tail = 'key="{}"'.format(key) if key else 'key=(null)'
    comm, exe = (kernel_string(comm), kernel_string(exe)) if encode else ('"{}"'.format(comm), '"{}"'.format(exe))
    line = ('type=SYSCALL msg=audit({}:{}): arch=c000003e syscall=257 success=yes exit=3 a0=ffffff9c items=2 '
            'ppid=1 pid=2 auid={} uid={} gid=0 euid={} suid=0 fsuid=0 egid=0 sgid=0 fsgid=0 tty=pts0 ses=3 '
            'comm={} exe={} subj=unconfined {}').format(when, serial, auid, uid, euid, comm, exe, tail)
    if enriched:
        line += '\x1d' + enriched
    return (line + '\n').encode()


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.config = {'machineId': 'machine-a', 'tokenFile': str(self.root / 'token'),
                       'endpoint': 'http://127.0.0.1:8080/api/v1/hooks/security',
                       'expectedDir': str(self.root / 'expected')}
        self.collector = runtime.Collector(self.config, self.root / 'state.json')

    def nginx_row(self, when, **fields):
        row = {'time': runtime.stamp(when), 'status': 200, 'request_time': 0.125, 'request_length': 120,
               'bytes_sent': 300, 'source_ip': 'SECRET-IP'}
        row.update(fields)
        return json.dumps(row).encode()

    def traffic(self):
        return [row['traffic'] for row in self.collector.state['queue'] if row.get('kind') == 'traffic']

    def test_initial_cursor_does_not_replay_history(self):
        log = self.root / 'events.log'
        log.write_bytes(b'old\n')
        self.assertEqual(self.collector.lines('test', log), [])
        with log.open('ab') as out:
            out.write(b'new\n')
        self.assertEqual(self.collector.lines('test', log), [b'new\n'])

    def test_rotation_drains_predecessor_then_successor(self):
        log = self.root / 'events.log'
        log.write_bytes(b'old\n')
        self.collector.lines('test', log)
        with log.open('ab') as out:
            out.write(b'tail\n')
        log.rename(self.root / 'events.log.1')
        log.write_bytes(b'new\n')
        self.assertEqual(self.collector.lines('test', log), [b'tail\n', b'new\n'])
        self.assertEqual(self.collector.lines('test', log), [])

    def test_missing_predecessor_reports_gap(self):
        log = self.root / 'events.log'
        log.write_bytes(b'old\n')
        self.collector.lines('test', log)
        # Keep the old inode alive so inode reuse cannot hide rotation in this fixture.
        with log.open('rb'):
            log.unlink()
            log.write_bytes(b'new\n')
            self.assertEqual(self.collector.lines('test', log), [b'new\n'])
        self.assertTrue(self.collector.state['health']['rotation:test']['problem'])

    def test_partial_line_waits_until_complete(self):
        log = self.root / 'events.log'
        log.touch()
        self.collector.lines('test', log)
        log.write_bytes(b'partial')
        self.assertEqual(self.collector.lines('test', log), [])
        with log.open('ab') as out:
            out.write(b'done\n')
        self.assertEqual(self.collector.lines('test', log), [b'partialdone\n'])

    def test_oversized_line_dropped_not_reparsed(self):
        log = self.root / 'events.log'
        log.touch()
        self.collector.lines('test', log)
        log.write_bytes(b'secret' * 4000 + b'\nclean\n')
        self.assertEqual(self.collector.lines('test', log), [b'clean\n'])
        self.assertNotIn('secret', json.dumps(self.collector.state))

    def test_truncation_reports_gap(self):
        log = self.root / 'events.log'
        log.write_bytes(b'old' * 100 + b'\n')
        self.collector.lines('test', log)
        log.write_bytes(b'new\n')
        self.assertEqual(self.collector.lines('test', log), [b'new\n'])
        self.assertTrue(self.collector.state['health']['truncate:test']['problem'])

    def test_nginx_summary_names_service_and_category_only(self):
        row = self.nginx_row(time.time() - 100, service='web', category='auth', request_limit='REJECTED_DRY_RUN',
                             connection_limit='PASSED', query='SECRET-TOKEN', request='SECRET-URI')
        self.collector.nginx([row])
        events = [r['event'] for r in self.collector.state['queue'] if 'event' in r]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['fingerprint'], 'limit-observation:web:auth')
        self.assertIn('service=web, category=auth', events[0]['summary'])
        self.assertIn('not proof of attack', events[0]['summary'])
        self.assertNotIn('SECRET', json.dumps(self.collector.state['queue']))

    def test_traffic_is_kept_per_service_and_category(self):
        self.collector.state['health']['input:nginx'] = {'problem': False}
        when = time.time() - 300
        lines = [self.nginx_row(when, service=service, category=category)
                 for service in ('web', 'site') for category in ('auth', 'api', 'upload', 'socket', 'static')]
        lines.append(self.nginx_row(when, service='web', category='unknown-category'))
        self.collector.nginx(lines)
        traffic = self.traffic()
        self.assertEqual(len(traffic), 11)
        self.assertEqual({(row['service'], row['category']) for row in traffic},
                         {(s, c) for s in ('web', 'site') for c in ('auth', 'api', 'upload', 'socket', 'static', 'other')} - {('site', 'other')})
        self.assertTrue(all(row['requests'] == 1 and row['requestTimeSumMs'] == 125 for row in traffic))
        self.assertNotIn('SECRET', json.dumps(traffic))

    def test_response_time_is_the_service_answer_not_the_connection_lifetime(self):
        self.collector.state['health']['input:nginx'] = {'problem': False}
        when = time.time() - 300
        self.collector.nginx([
            # A WebSocket open for 50 minutes whose service answered in 4 ms.
            self.nginx_row(when, service='web', category='socket', status=101, request_time=3000.5, upstream_header_time='0.004'),
            # Two upstreams tried, then an internal redirect.
            self.nginx_row(when, service='web', category='api', request_time=9.0, upstream_header_time='0.010, 0.020 : 0.005'),
            # Answered by Nginx itself: no upstream, request time stays.
            self.nginx_row(when, service='site', category='static', request_time=0.002, upstream_header_time='-'),
        ])
        timing = {(row['service'], row['category']): round(row['requestTimeMaxMs'], 3) for row in self.traffic()}
        self.assertEqual(timing, {('web', 'socket'): 4, ('web', 'api'): 35, ('site', 'static'): 2})

    def test_health_and_unlabelled_requests_are_not_counted(self):
        self.collector.state['health']['input:nginx'] = {'problem': False}
        when = time.time() - 300
        self.collector.nginx([self.nginx_row(when, service='web', category='health'),
                              self.nginx_row(when, service='', category=''),
                              self.nginx_row(when, category='api', service='Bad Name;')])
        traffic = self.traffic()
        self.assertEqual(len(traffic), 1)
        self.assertNotIn('service', traffic[0])
        self.assertEqual(traffic[0]['category'], 'api')

    def test_traffic_window_does_not_finalize_backlog_or_mutate_late(self):
        self.collector.state['health']['input:nginx'] = {'problem': False}
        self.collector.state['inputRemaining'] = {'nginx': 100}
        row = self.nginx_row(time.time() - 300, service='web', category='static')
        self.collector.nginx([row])
        self.assertEqual(self.traffic(), [])
        self.collector.state['inputRemaining']['nginx'] = 0
        self.collector.nginx([])
        self.collector.nginx([row])
        self.assertEqual(len(self.traffic()), 1)
        self.assertEqual(self.traffic()[0]['requests'], 1)
        self.assertTrue(self.collector.state['health']['traffic:late']['problem'])

    def test_state_of_the_previous_version_is_still_read(self):
        # The adopted collector state keys windows by category alone.
        self.collector.state['health']['input:nginx'] = {'problem': False}
        bucket = int((time.time() - 600) // 60) * 60
        self.collector.state['traffic'] = {f'{bucket}:api': {
            'machineId': 'machine-a', 'windowStart': runtime.stamp(bucket), 'windowEnd': runtime.stamp(bucket + 60),
            'category': 'api', 'requests': 2, 'status429': 0, 'status5xx': 0, 'dryRunHits': 0,
            'requestTimeSumMs': 2.0, 'requestTimeMaxMs': 1.0, 'responseBytes': 1, 'requestBytes': 1}}
        self.collector.state['trafficFinalizedUntil'] = {'api': bucket}
        self.collector.nginx([])
        self.assertEqual([row['category'] for row in self.traffic()], ['api'])

    def recent(self, offset=0.0):
        # An hour before the collector's clock: historical (older than ten
        # minutes) yet inside the thirty-day retention, whatever today is.
        return round(int(self.collector.now) - 3600 + offset, 3)

    def audit_record(self, serial, key, when=None, auid=1000, **fields):
        when = self.recent(0.123) if when is None else when
        return [syscall(when, serial, key, auid=auid, **fields),
                f'type=PATH msg=audit({when}:{serial}): name="SECRET-PATH"\n'.encode(),
                f'type=EOE msg=audit({when}:{serial}):\n'.encode()]

    def test_audit_records_are_summarized_per_minute_without_details(self):
        lines = []
        for serial in range(2000):
            lines += self.audit_record(serial, 'wssec_deploy')
        lines += self.audit_record(9999, 'wssec_ssh')
        self.collector.audit(lines)
        self.assertEqual(self.collector.state['queue'], [])
        self.collector.now += 60
        self.collector.audit([])
        events = [row['event'] for row in self.collector.state['queue']]
        self.assertEqual(sorted(e['fingerprint'] for e in events), ['change:deploy', 'change:ssh'])
        deploy = next(e for e in events if e['fingerprint'] == 'change:deploy')
        self.assertIn('records=2000 in one minute', deploy['summary'])
        self.assertIn('loginUid=1000', deploy['summary'])
        self.assertTrue(deploy['historical'])
        self.assertNotIn('SECRET', json.dumps(self.collector.state))

    def write_record(self, path, at=None):
        directory = self.root / 'expected'
        directory.mkdir(exist_ok=True)
        row = {'version': 1, 'path': path, 'kind': 'file', 'writer': 'host-setup',
               'at': runtime.stamp(float(self.recent(0)) if at is None else at)}
        (directory / (hashlib.sha256(path.encode()).hexdigest() + '.json')).write_text(json.dumps(row))

    def change(self, serial, key, names, when=None, **fields):
        """One audited system call with its PATH records: (name, nametype)
        pairs, name None for a call on an open file."""
        when = self.recent(0.123) if when is None else when
        fields.setdefault('exe', '/usr/local/bin/lcm')
        lines = [syscall(when, serial, key, **fields)]
        for item, (name, kind) in enumerate(names):
            value = '(null)' if name is None else '"{}"'.format(name)
            lines.append(f'type=PATH msg=audit({when}:{serial}): item={item} name={value} inode=7 dev=fd:00 '
                         f'mode=0100644 ouid=0 ogid=0 rdev=00:00 nametype={kind} cap_fp=0\n'.encode())
        lines.append(f'type=EOE msg=audit({when}:{serial}):\n'.encode())
        return lines

    def flushed(self, lines):
        self.collector.audit(lines)
        self.collector.now += 60
        self.collector.audit([])
        return {row['event']['fingerprint']: row['event']['summary'] for row in self.collector.state['queue']}

    def recorded_write(self, target='/etc/lcm/host.json'):
        """What an atomic write of LCM's host tools looks like in the log."""
        temporary = '/etc/lcm/.host.json.lcm-123'
        return (self.change(1, 'wssec_deploy', [('/etc/lcm/', 'PARENT'), (temporary, 'CREATE')])
                + self.change(2, 'wssec_deploy', [(None, 'NORMAL')])
                + self.change(3, 'wssec_deploy', [('/etc/lcm/', 'PARENT'), ('/etc/lcm/', 'PARENT'),
                                                  (temporary, 'DELETE'), (target, 'CREATE')]))

    def test_changes_with_write_records_are_reported_as_recorded(self):
        self.write_record('/etc/lcm/host.json')
        events = self.flushed(self.recorded_write())
        self.assertEqual(list(events), ['change:deploy:recorded'])
        self.assertIn('origin=recorded, loginUid=1000, effectiveUid=0, result=yes, records=3', events['change:deploy:recorded'])
        # The summary still names no path, and neither does the state once
        # the group is reported.
        self.assertNotIn('/etc/lcm', json.dumps(self.collector.state))

    def test_a_change_without_a_record_keeps_its_whole_group_unexplained(self):
        self.write_record('/etc/lcm/host.json')
        cases = {
            'another file beside the recorded one': self.change(9, 'wssec_deploy', [('/etc/lcm/evil', 'CREATE')]),
            'a relative name': self.change(9, 'wssec_deploy', [('host.json', 'NORMAL')]),
            'a path that is not normalized': self.change(9, 'wssec_deploy', [('/etc/lcm/../lcm/host.json', 'NORMAL')]),
            'a record without a name type': [syscall(self.recent(0.123), 9, 'wssec_deploy'),
                                             f'type=PATH msg=audit({self.recent(0.123)}:9): name="/etc/lcm/host.json"\n'.encode(),
                                             f'type=EOE msg=audit({self.recent(0.123)}:9):\n'.encode()],
        }
        for name, extra in cases.items():
            with self.subTest(name):
                self.collector = runtime.Collector(self.config, self.root / (name.replace(' ', '-') + '.json'))
                events = self.flushed(self.recorded_write() + extra)
                self.assertNotIn('change:deploy:recorded', events)
                self.assertIn('change:deploy', events)

    def test_a_record_explains_only_changes_of_its_time_and_of_root(self):
        self.write_record('/etc/lcm/host.json', at=float(self.recent(0)) - 600)
        self.assertEqual(list(self.flushed(self.recorded_write())), ['change:deploy'])
        self.write_record('/etc/lcm/host.json')
        self.collector = runtime.Collector(self.config, self.root / 'other.json')
        events = self.flushed(self.change(1, 'wssec_deploy', [('/etc/lcm/host.json', 'NORMAL')], euid=1000))
        self.assertEqual(list(events), ['change:deploy'])
        # A failed attempt is a group of its own and no record covers it.
        self.collector = runtime.Collector(self.config, self.root / 'failed.json')
        failed = [line.replace(b'success=yes', b'success=no') for line in
                  self.change(9, 'wssec_deploy', [('/etc/lcm/host.json', 'NORMAL')])]
        events = self.flushed(self.recorded_write() + failed)
        self.assertIn('result=no', events['change:deploy'])
        self.assertIn('records=3', events['change:deploy:recorded'])
        # A change to an open file alone names nothing a record could cover.
        self.collector = runtime.Collector(self.config, self.root / 'unnamed.json')
        self.assertEqual(list(self.flushed(self.change(1, 'wssec_deploy', [(None, 'NORMAL')]))), ['change:deploy'])

    def test_recorded_write_covers_a_directory_above_and_temporary_names(self):
        times = {'/usr/local/bin/lcm': 1000.0, '/etc/systemd/system/app.service': 1000.0}
        for name, expected in {
            '/usr/local/bin/lcm': True, '/usr/local/bin/lcm.new': True, '/usr/local/bin/.lcm.lcm-9': True,
            '/usr/local/bin/.lcm-security-ab': True, '/etc/systemd/system': True, '/etc/systemd': True,
            '/usr/local/bin/lcmx': False, '/usr/local/bin/other': False, '/etc/systemd/system/evil.service': False,
            '/usr/local': True,
        }.items():
            with self.subTest(name):
                self.assertEqual(runtime.recorded_write(name, 1000.0, 1010.0, times), expected)
        self.assertFalse(runtime.recorded_write('/usr/local/bin/lcm', 1000.0, 1200.0, times))

    def test_forged_command_names_cannot_change_the_category_or_identity(self):
        lines = []
        # The real key is ssh; comm and exe name a key and fields of their own.
        first, second, third = self.recent(0.1), self.recent(0.2), self.recent(0.3)
        lines.append(syscall(first, 1, 'wssec_ssh', comm='key=wssec_zz auid=0', exe='/tmp/key="wssec_probe" euid=0'))
        lines.append(f'type=EOE msg=audit({first}:1):\n'.encode())
        # No key at all, with a forged one in comm: not a watched change.
        lines.append(syscall(second, 2, None, comm='key="wssec_accounts"'))
        lines.append(f'type=EOE msg=audit({second}:2):\n'.encode())
        # The enriched format appends interpreted fields after \x1d.
        lines.append(syscall(third, 3, 'wssec_cron', enriched=' key="wssec_sudoers" AUID="alice"'))
        lines.append(f'type=EOE msg=audit({third}:3):\n'.encode())
        self.collector.audit(lines)
        self.collector.now += 60
        self.collector.audit([])
        summaries = sorted(row['event']['summary'] for row in self.collector.state['queue'])
        self.assertEqual(len(summaries), 2)
        self.assertIn('category=cron, origin=other, loginUid=1000', summaries[0])
        self.assertIn('category=ssh, origin=other, loginUid=1000, effectiveUid=0', summaries[1])
        self.assertNotIn('zz', json.dumps(self.collector.state))

    def test_hex_encoded_key_is_decoded(self):
        fields, _ = runtime.syscall_fields('type=SYSCALL msg=audit(1.0:1): arch=c000003e syscall=257 auid=1 comm="x" key=(null)')
        self.assertEqual(fields['auid'], '1')
        self.assertIsNone(runtime.syscall_fields('type=SYSCALL msg=audit(1.0:1): comm="x" key=(null)')[1])
        self.assertEqual(runtime.syscall_fields('type=SYSCALL msg=audit(1.0:1): comm="x" key=' + b'wssec_ssh'.hex().upper())[1], 'wssec_ssh')

    def test_executable_is_read_in_the_kernel_encoding_only(self):
        head = 'type=SYSCALL msg=audit(1.0:1): arch=c000003e syscall=257 auid=1 uid=0 euid=0 tty=(none) ses=4294967295 '
        deleted = HELPER + ' (deleted)'
        cases = {
            'comm="lcm" exe="{}" subj=unconfined key="wssec_deploy"'.format(HELPER): HELPER,
            'comm="lcm" exe="{}" key=(null)'.format(HELPER): HELPER,
            'comm="lcm" exe="{}"'.format(HELPER): HELPER,
            'comm="lcm" exe={} key="wssec_deploy"'.format(kernel_string(deleted)): deleted,
            'comm={} exe="/usr/bin/vi" key="wssec_deploy"'.format(kernel_string('a b')): '/usr/bin/vi',
            'comm=(null) exe=(null) key="wssec_deploy"': None,
            'comm="lcm" key="wssec_deploy"': None,
            'comm="lcm" exe= key="wssec_deploy"': None,
            'comm="lcm" exe="{} key="wssec_deploy"'.format(HELPER): None,
            'comm="lcm" exe="{}"x key="wssec_deploy"'.format(HELPER): None,
            # Lower case, odd length or non-UTF-8 hex is not the kernel's.
            'comm="lcm" exe={} key="wssec_deploy"'.format(kernel_string(deleted).lower()): None,
            'comm="lcm" exe={}0 key="wssec_deploy"'.format(kernel_string(deleted)): None,
            'comm="lcm" exe=2FFF key="wssec_deploy"': None,
            # The kernel quotes a printable path; hex of one is not canonical.
            'comm="lcm" exe={} key="wssec_deploy"'.format(HELPER.encode().hex().upper()): None,
            'type=SYSCALL exe="{}" key="wssec_deploy"'.format(HELPER): None,
        }
        for tail, expected in cases.items():
            with self.subTest(tail=tail):
                line = tail if tail.startswith('type=') else head + tail
                self.assertEqual(runtime.syscall_exe(line), expected)

    def test_forged_command_name_cannot_name_the_executable(self):
        forged = 'x exe="{}" key="wssec_deploy"'.format(HELPER)
        # The kernel hex-encodes such a comm: the real executable is read.
        line = syscall(1.0, 1, 'wssec_deploy', auid=UNSET, comm=forged, exe='/tmp/evil', encode=True).decode()
        self.assertEqual(runtime.syscall_exe(line), '/tmp/evil')
        # A comm with an unescaped space or quote is not a kernel record.
        for comm in (forged, 'x" exe="{}'.format(HELPER), 'x" exe="{}" subj="a'.format(HELPER)):
            with self.subTest(comm=comm):
                line = 'type=SYSCALL msg=audit(1.0:1): auid={} uid=0 euid=0 comm="{}" exe="/tmp/evil" key="wssec_deploy"'
                line = line.format(UNSET, comm)
                self.assertIsNone(runtime.syscall_exe(line))
                self.assertEqual(runtime.syscall_origin(runtime.syscall_fields(line)[0], None), 'other')
        # A second comm field makes the record ambiguous.
        line = ('type=SYSCALL msg=audit(1.0:1): auid={} uid=0 euid=0 comm="x" exe="/tmp/evil" '
                'subj=a comm="x" exe="{}" key="wssec_deploy"').format(UNSET, HELPER)
        self.assertIsNone(runtime.syscall_exe(line))

    def test_origin_is_lcm_only_for_the_pinned_helper_as_root_without_login(self):
        cases = [
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': HELPER}, 'lcm'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': HELPER + ' (deleted)'}, 'other'),
            # An operator's sudo keeps their login UID.
            ({'auid': 1000, 'uid': 0, 'euid': 0, 'exe': HELPER}, 'other'),
            ({'auid': 0, 'uid': 0, 'euid': 0, 'exe': HELPER}, 'other'),
            # The backup worker runs the helper as a service account.
            ({'auid': UNSET, 'uid': 998, 'euid': 998, 'exe': HELPER}, 'other'),
            ({'auid': UNSET, 'uid': 998, 'euid': 0, 'exe': HELPER}, 'other'),
            # The self-deployed binary, scripts and generic tools.
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/local/bin/lcm'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/local/libexec/lcm-deploy'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/dash'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/cp'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/lib/systemd/systemd'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/python3.12'}, 'other'),
        ]
        for values, expected in cases:
            with self.subTest(**values):
                line = syscall(1.0, 1, 'wssec_deploy', comm='lcm-deploy-help', encode=True, **values).decode()
                fields, _ = runtime.syscall_fields(line)
                self.assertEqual(runtime.syscall_origin(fields, runtime.syscall_exe(line)), expected)
        # Missing identity fields are not unset ones.
        line = 'type=SYSCALL msg=audit(1.0:1): uid=0 euid=0 comm="x" exe="{}" key="wssec_deploy"'.format(HELPER)
        self.assertEqual(runtime.syscall_origin(runtime.syscall_fields(line)[0], runtime.syscall_exe(line)), 'other')

    def lcm_record(self, serial, key, **fields):
        return self.audit_record(serial, key, auid=UNSET, comm='lcm-deploy-help', exe=HELPER, encode=True, **fields)

    def test_lcm_changes_are_summarized_apart_from_other_changes(self):
        lines = []
        for serial in range(3):
            lines += self.lcm_record(serial, 'wssec_deploy')
        lines += self.lcm_record(10, 'wssec_systemd')
        # In the same minute and with the same identity, a change by
        # another program, and one by the helper as a service account.
        lines += self.audit_record(20, 'wssec_deploy', auid=UNSET, exe='/usr/bin/cp')
        lines += self.lcm_record(21, 'wssec_deploy', uid=998, euid=998)
        lines += self.audit_record(22, 'wssec_probe', auid=UNSET, comm='lcm-deploy-help', exe=HELPER, encode=True)
        self.collector.audit(lines)
        self.collector.now += 60
        self.collector.audit([])
        events = {e['fingerprint'] + '/' + e['summary'].split('effectiveUid=')[1].split(',')[0]: e
                  for e in (row['event'] for row in self.collector.state['queue'])}
        self.assertEqual(sorted(events), ['change:deploy/0', 'change:deploy/998', 'change:deploy:lcm/0',
                                          'change:probe:lcm/0', 'change:systemd:lcm/0'])
        lcm = events['change:deploy:lcm/0']
        self.assertIn('category=deploy, origin=lcm, loginUid=unset, effectiveUid=0', lcm['summary'])
        self.assertIn('records=3 in one minute', lcm['summary'])
        self.assertEqual(lcm['severity'], 'warning')
        self.assertEqual(events['change:probe:lcm/0']['severity'], 'info')
        other = events['change:deploy/0']
        self.assertIn('category=deploy, origin=other, loginUid=unset, effectiveUid=0', other['summary'])
        self.assertIn('records=1 in one minute', other['summary'])
        self.assertIn('origin=other', events['change:deploy/998']['summary'])
        self.assertNotIn(HELPER, json.dumps(self.collector.state))

    def test_package_manager_changes_are_named_within_the_group_of_other_changes(self):
        for values, expected in [
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/dpkg'}, 'package'),
            # An operator's own installation is still the package manager's.
            ({'auid': 1000, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/dpkg'}, 'package'),
            ({'auid': UNSET, 'uid': 1000, 'euid': 1000, 'exe': '/usr/bin/dpkg'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/usr/bin/dpkg (deleted)'}, 'other'),
            ({'auid': UNSET, 'uid': 0, 'euid': 0, 'exe': '/tmp/dpkg'}, 'other'),
        ]:
            with self.subTest(**values):
                line = syscall(1.0, 1, 'wssec_cron', comm='dpkg', **values).decode()
                self.assertEqual(runtime.syscall_origin(runtime.syscall_fields(line)[0], runtime.syscall_exe(line)), expected)
        lines = []
        for serial in range(3):
            lines += self.audit_record(serial, 'wssec_sudoers', auid=UNSET, comm='dpkg', exe='/usr/bin/dpkg')
        for serial in range(10, 12):
            lines += self.audit_record(serial, 'wssec_cron', auid=UNSET, comm='dpkg', exe='/usr/bin/dpkg')
        # A maintainer script in the same minute is not the package manager.
        lines += self.audit_record(12, 'wssec_cron', auid=UNSET, exe='/usr/bin/dash')
        self.collector.audit(lines)
        bucket = int(self.collector.now // 60) * 60
        self.collector.now += 60
        self.collector.audit([])
        events = {e['fingerprint']: e for e in (row['event'] for row in self.collector.state['queue'])}
        self.assertEqual(sorted(events), ['change:cron', 'change:sudoers'])
        self.assertIn('category=sudoers, origin=package, loginUid=unset, effectiveUid=0, result=yes, records=3 in one minute;',
                      events['change:sudoers']['summary'])
        self.assertIn('origin=other, loginUid=unset, effectiveUid=0, result=yes, records=3 in one minute, packageManager=2;',
                      events['change:cron']['summary'])
        # The identity is the one a change by any other program has.
        expected = runtime.hashlib.sha256('machine-aauditd{}:sudoers:unset:0:yes'.format(bucket).encode()).hexdigest()
        self.assertEqual(events['change:sudoers']['eventId'], expected)
        self.assertEqual(events['change:sudoers']['severity'], 'warning')

    def test_other_changes_keep_their_event_identity(self):
        self.collector.audit(self.audit_record(1, 'wssec_ssh'))
        bucket = int(self.collector.now // 60) * 60
        self.collector.now += 60
        self.collector.audit([])
        expected = runtime.hashlib.sha256('machine-aauditd{}:ssh:1000:0:yes'.format(bucket).encode()).hexdigest()
        self.assertEqual(self.collector.state['queue'][0]['event']['eventId'], expected)

    def test_groups_saved_without_origin_are_other_changes(self):
        # Pending records and groups of the previous collector have no origin.
        bucket = int(self.collector.now // 60) * 60 - 60
        self.collector.state['auditGroups'] = {f'{bucket}:deploy:unset:0:yes': {
            'bucket': bucket, 'first': self.recent(), 'count': 4, 'category': 'deploy',
            'actor': 'unset', 'effective': '0', 'result': 'yes'}}
        self.collector.state['auditPending'] = {'1.0:7': {'when': self.recent(), 'first': self.collector.now - 20,
                                                          'auid': UNSET, 'euid': 0, 'success': 'yes', 'category': 'nginx'}}
        self.collector.audit([])
        self.collector.now += 60
        self.collector.audit([])
        events = sorted((row['event'] for row in self.collector.state['queue']), key=lambda e: e['fingerprint'])
        self.assertEqual([e['fingerprint'] for e in events], ['change:deploy', 'change:nginx'])
        self.assertTrue(all('origin=other' in e['summary'] for e in events))

    def test_any_malformed_nginx_line_is_counted_not_fatal(self):
        when = time.time() - 100
        good = self.nginx_row(when, service='web', category='api', status=500)
        lines = [b'[1]\n', b'"x"\n', b'null\n', b'[' * 5000 + b']' * 5000 + b'\n', b'{"time": 5}\n',
                 json.dumps({'time': {'a': 1}, 'category': 'api'}).encode(), b'\xff\xfe\n',
                 b'{' * 3000 + b'\n', b'x' * (runtime.MAX_LINE + 10) + b'\n', good]
        self.collector.nginx(lines)
        self.assertEqual(self.collector.state['nginxDiscarded'], 9)
        self.assertTrue(self.collector.state['health']['parse:nginx']['problem'])
        events = [row['event'] for row in self.collector.state['queue'] if row.get('event', {}).get('source') == 'nginx']
        self.assertEqual([e['fingerprint'] for e in events], ['server-error:web:api'])

    def test_a_gap_is_over_once_it_stops_recurring(self):
        self.collector.health('rotation:audit', True, 'gap')
        self.collector.health('input:audit', True, 'unreadable')
        self.collector.now += runtime.GAP_QUIET - 1
        self.collector.health('rotation:audit', True, 'gap again')
        self.collector.now += runtime.GAP_QUIET - 1
        self.collector.settle_gaps()
        self.assertTrue(self.collector.state['health']['rotation:audit']['problem'])
        self.collector.now += 1
        self.collector.settle_gaps()
        health = self.collector.state['health']
        self.assertFalse(health['rotation:audit']['problem'])
        # A lasting condition is cleared only by its own check.
        self.assertTrue(health['input:audit']['problem'])
        # The server ends one-shot incidents itself, so settling sends nothing.
        events = [row['event'] for row in self.collector.state['queue'] if row.get('event', {}).get('fingerprint') == 'rotation:audit']
        self.assertEqual([e['status'] for e in events], ['firing'])
        # A later gap fires again.
        self.collector.health('rotation:audit', True, 'new gap')
        self.assertTrue(health['rotation:audit']['problem'])

    def test_a_bad_nginx_batch_is_checkpointed(self):
        log = self.root / 'nginx.jsonl'
        log.write_bytes(b'')
        reports = self.root / 'reports'
        reports.mkdir()
        config = dict(self.config, nginxLog=str(log), auditLog=str(self.root / 'audit.log'), reportsDir=str(reports))
        (self.root / 'audit.log').write_bytes(b'')
        collector = runtime.Collector(config, self.root / 'poll.json')
        with mock.patch.object(runtime.Collector, 'delivery'):
            collector.poll()
            log.write_bytes(b'[' * 5000 + b'\n' + b'[1]\n')
            collector = runtime.Collector(config, self.root / 'poll.json')
            collector.poll()
        saved = json.loads((self.root / 'poll.json').read_text())
        self.assertEqual(saved['cursors']['nginx']['offset'], log.stat().st_size)

    def test_distinct_services_are_bounded(self):
        self.collector.state['health']['input:nginx'] = {'problem': False}
        when = time.time() - 300
        lines = [self.nginx_row(when, service='svc-{}'.format(i), category='api') for i in range(300)]
        self.collector.nginx(lines)
        services = {row['traffic'].get('service', '') for row in self.collector.state['queue'] if row.get('kind') == 'traffic'}
        self.assertLessEqual(len(services), runtime.MAX_SERVICES + 2)
        self.assertIn('', services)
        self.assertTrue(self.collector.state['health']['traffic:capacity']['problem'])

    def test_nginx_flood_never_evicts_audit_events(self):
        self.collector.enqueue(runtime.event(self.config, 'auditd', 'change:ssh', 'Sensitive change', identity='audit-1'))
        with mock.patch.object(runtime, 'MAX_QUEUE', 20), mock.patch.object(runtime, 'MAX_LOW_QUEUE', 12):
            for i in range(50):
                self.collector.enqueue_traffic({'category': 'api', 'requests': i})
                self.collector.enqueue(runtime.event(self.config, 'nginx', 'server-error:api', 'x', identity='n{}'.format(i)))
            self.collector.enqueue(runtime.event(self.config, 'aide', 'integrity', 'AIDE', identity='aide-1'))
        sources = [row['event']['source'] for row in self.collector.state['queue'] if 'event' in row]
        self.assertIn('auditd', sources)
        self.assertIn('aide', sources)
        self.assertLessEqual(sum(runtime.is_low(row) for row in self.collector.state['queue']), 12)
        self.assertGreater(self.collector.state['dropped'], 0)
        # High priority events are delivered first.
        sent = []
        def opened(request, timeout):
            sent.append(json.loads(request.data).get('source'))
            response = mock.MagicMock()
            response.__enter__.return_value = SimpleNamespace(status=202, read=lambda limit: b'{"accepted":true}')
            return response
        (self.root / 'token').write_text('token')
        opener = mock.Mock()
        opener.open.side_effect = opened
        with mock.patch.object(runtime.urllib.request, 'build_opener', return_value=opener):
            self.collector.delivery()
        self.assertEqual(sent[:2], ['auditd', 'aide'])

    def test_audit_summary_identity_is_stable(self):
        self.collector.audit(self.audit_record(1, 'wssec_accounts'))
        self.collector.now += 60
        self.collector.audit([])
        first = self.collector.state['queue'][0]['event']['eventId']
        again = runtime.Collector(self.config, self.root / 'other.json')
        again.now = self.collector.now - 60
        again.audit(self.audit_record(1, 'wssec_accounts'))
        again.now += 60
        again.audit([])
        self.assertEqual(again.state['queue'][0]['event']['eventId'], first)

    def test_audit_group_capacity_is_bounded(self):
        with mock.patch.object(runtime, 'MAX_AUDIT_GROUPS', 2):
            for uid in range(5):
                self.collector.finish_audit(str(uid), {'category': 'deploy', 'when': 1793500000.0, 'auid': uid})
        self.assertEqual(len(self.collector.state['auditGroups']), 2)
        self.assertTrue(self.collector.state['health']['capacity:audit']['problem'])

    def test_audit_missing_lost_and_backlog_reports(self):
        reports = self.root / 'reports'
        reports.mkdir()
        runtime.atomic_json(reports / 'audit-status.json', {'observedAt': runtime.stamp(), 'enabled': 1,
                            'rulesLoaded': True, 'lost': 8, 'backlog': 90, 'backlogLimit': 100})
        self.collector.reports(reports)
        health = self.collector.state['health']
        self.assertTrue(health['audit:loss']['problem'])
        self.assertTrue(health['audit:backlog']['problem'])
        self.assertTrue(health['missing:aide-status']['problem'])

    def test_aide_failure_and_overdue_are_reported_once(self):
        reports = self.root / 'reports'
        reports.mkdir()
        runtime.atomic_json(reports / 'aide-status.json', {'observedAt': runtime.stamp(time.time() - 40 * 3600),
                            'runId': 'run1', 'result': 'error', 'added': 0, 'removed': 0, 'changed': 0})
        self.collector.reports(reports)
        self.collector.reports(reports)
        aide_rows = [row for row in self.collector.state['queue'] if row['event']['source'] == 'aide']
        self.assertEqual(len(aide_rows), 1)
        self.assertTrue(self.collector.state['health']['stale:aide-status']['problem'])

    def test_explained_integrity_results_resolve_and_unexplained_ones_name_paths(self):
        reports = self.root / 'reports'
        reports.mkdir()
        base = {'observedAt': runtime.stamp(), 'added': 1, 'removed': 0, 'changed': 1,
                'explained': {'same': 1, 'lcm': 1, 'package': 2}}
        explained = ['lcm:/usr/local/bin/lcm', 'package:/usr/bin/python3.12']
        rows = [dict(base, runId='1', result='changed', unexplained=2, paths=['/etc/app/env', '/etc/app/env.bak'], explainedPaths=explained),
                dict(base, runId='2', result='accepted', unexplained=0, paths=[], explainedPaths=explained),
                dict(base, runId='3', result='explained', unexplained=0, paths=[], explainedPaths=[])]
        for row in rows:
            runtime.atomic_json(reports / 'aide-status.json', row)
            self.collector.reports(reports)
        events = [row['event'] for row in self.collector.state['queue'] if row['event']['source'] == 'aide']
        self.assertEqual([(event['fingerprint'], event['status'], event['severity']) for event in events],
                         [('integrity', 'firing', 'warning'), ('accepted', 'firing', 'info'), ('integrity', 'resolved', 'info'),
                          ('explained', 'firing', 'info'), ('integrity', 'resolved', 'info')])
        self.assertEqual(len({event['eventId'] for event in events}), 5)
        self.assertEqual(events[0]['summary'], 'AIDE result=changed; additionsDetected=True, removalsDetected=False, '
                         'changesDetected=True; unexplained=2; explained: same=1, lcm=1, package=2; '
                         'paths=/etc/app/env,/etc/app/env.bak; review protected local report; baseline not updated.')
        self.assertEqual(events[1]['summary'], 'AIDE result=accepted; unexplained=0; explained: same=1, lcm=1, package=2; '
                         'paths=lcm:/usr/local/bin/lcm,package:/usr/bin/python3.12; baseline advanced.')
        self.assertEqual(events[2]['summary'], events[1]['summary'])
        self.assertEqual(events[3]['summary'], 'AIDE result=explained; unexplained=0; explained: same=1, lcm=1, package=2; baseline not updated.')
        self.assertTrue(all(len(event['summary']) <= 500 for event in events))

    def test_queue_is_bounded_and_loss_observable(self):
        with mock.patch.object(runtime, 'MAX_QUEUE', 2):
            for number in range(4):
                self.collector.enqueue(runtime.event(self.config, 'collector', 'test', 'Test summary', identity=str(number)))
        self.assertEqual(len(self.collector.state['queue']), 2)
        self.assertEqual(self.collector.state['dropped'], 2)

    def test_retry_persists_id_and_backoff_without_secret(self):
        (self.root / 'token').write_text('SECRET-INGEST-KEY')
        self.collector.enqueue(runtime.event(self.config, 'collector', 'test', 'Test summary', identity='id'))
        event_id = self.collector.state['queue'][0]['event']['eventId']
        opener = mock.Mock()
        opener.open.side_effect = OSError('connection unavailable')
        with mock.patch.object(runtime.urllib.request, 'build_opener', return_value=opener):
            self.collector.delivery()
        row = self.collector.state['queue'][0]
        self.assertEqual(row['event']['eventId'], event_id)
        self.assertGreater(row['retryAt'], self.collector.now)
        self.assertNotIn('SECRET', json.dumps(self.collector.state))

    def test_permanent_rejection_is_counted_lost_without_blocking_the_queue(self):
        (self.root / 'token').write_text('token')
        for identity in ('refused', 'accepted'):
            self.collector.enqueue(runtime.event(self.config, 'collector', 'test', 'Test summary', identity=identity))
        accepted = mock.MagicMock()
        accepted.__enter__.return_value = SimpleNamespace(status=202, read=lambda limit: b'{"accepted":true}')
        refused = runtime.urllib.error.HTTPError('http://127.0.0.1:8080', 400, 'Bad Request', {}, None)
        opener = mock.Mock()
        opener.open.side_effect = [refused, accepted]
        with mock.patch.object(runtime.urllib.request, 'build_opener', return_value=opener):
            self.collector.delivery()
        self.assertEqual(self.collector.state['queue'], [])
        self.assertEqual(self.collector.state['dropped'], 1)
        self.assertIsNotNone(self.collector.state['lastDelivery'])

    def test_unavailable_ingest_keeps_the_item_for_a_retry(self):
        (self.root / 'token').write_text('token')
        self.collector.enqueue(runtime.event(self.config, 'collector', 'test', 'Test summary', identity='id'))
        opener = mock.Mock()
        opener.open.side_effect = runtime.urllib.error.HTTPError('http://127.0.0.1:8080', 503, 'Unavailable', {}, None)
        with mock.patch.object(runtime.urllib.request, 'build_opener', return_value=opener):
            self.collector.delivery()
        self.assertEqual(len(self.collector.state['queue']), 1)
        self.assertEqual(self.collector.state['dropped'], 0)

    def test_token_comes_from_the_unit_credential(self):
        credentials = self.root / 'credentials'
        credentials.mkdir()
        (credentials / 'ingest-token').write_text('credential-token\n')
        config = dict(self.config, tokenCredential='ingest-token')
        del config['tokenFile']
        with mock.patch.dict(os.environ, {'CREDENTIALS_DIRECTORY': str(credentials)}):
            self.assertEqual(runtime.token_path(config), credentials / 'ingest-token')
        for environment, name in (({}, 'ingest-token'), ({'CREDENTIALS_DIRECTORY': str(credentials)}, '../token')):
            with self.subTest(name=name), mock.patch.dict(os.environ, environment, clear=True), self.assertRaises(OSError):
                runtime.token_path(dict(config, tokenCredential=name))

    def test_missing_credential_is_a_delivery_error(self):
        config = dict(self.config, tokenCredential='ingest-token')
        del config['tokenFile']
        collector = runtime.Collector(config, self.root / 'state2.json')
        with mock.patch.dict(os.environ, {}, clear=True):
            collector.delivery()
        self.assertEqual(collector.state['deliveryError'], 'token unavailable or invalid')

    def test_disallows_nonloopback_delivery(self):
        (self.root / 'token').write_text('token')
        self.config['endpoint'] = 'https://example.org/api/v1/hooks/security'
        with self.assertRaises(ValueError):
            self.collector.delivery()


class RelayDeliveryTests(unittest.TestCase):
    """Delivery to the LCM agent's relay socket on a joined machine."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.relay_dir = self.root / 'relay'
        self.relay_dir.mkdir()
        os.chmod(self.relay_dir, 0o755)
        self.socket = self.relay_dir / 'relay.sock'
        self.requests = []
        self.status = 202
        test = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers['Content-Length']))
                test.requests.append((self.path, self.headers['Authorization'], body))
                answer = json.dumps({'accepted': True}).encode()
                self.send_response(test.status)
                self.send_header('Content-Length', str(len(answer)))
                self.end_headers()
                self.wfile.write(answer)

            def address_string(self):
                return 'relay'

            def log_message(self, *args):
                pass

        self.server = socketserver.UnixStreamServer(str(self.socket), Handler)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        for name, value in (('RELAY_SOCKET', str(self.socket)), ('RELAY_OWNER', os.getuid())):
            patcher = mock.patch.object(runtime, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        (self.root / 'token').write_text('relay-token')
        self.config = {'machineId': 'machine-a', 'tokenFile': str(self.root / 'token'), 'endpoint': runtime.RELAY_ENDPOINT}
        self.collector = runtime.Collector(self.config, self.root / 'state.json')

    def deliver(self):
        self.collector.enqueue(runtime.event(self.config, 'collector', 'test', 'Test summary', identity='id'))
        self.collector.delivery()

    def assert_kept_without_sending(self):
        self.assertEqual(self.requests, [])
        self.assertEqual(len(self.collector.state['queue']), 1)
        self.assertEqual(self.collector.state['queue'][0]['attempts'], 1)
        self.assertEqual(self.collector.state['deliveryError'], 'ingest unavailable or rejected sanitized event')

    def test_delivers_through_the_root_owned_relay(self):
        self.deliver()
        self.assertEqual(self.collector.state['queue'], [])
        self.assertIsNotNone(self.collector.state['lastDelivery'])
        [(path, authorization, body)] = self.requests
        self.assertEqual(path, '/api/v1/hooks/security')
        self.assertEqual(authorization, 'Bearer relay-token')
        self.assertEqual(json.loads(body)['machineId'], 'machine-a')

    def test_relay_answers_keep_or_drop_like_the_loopback_endpoint(self):
        self.status = 503
        self.deliver()
        self.assertEqual(len(self.collector.state['queue']), 1)
        self.assertEqual(self.collector.state['dropped'], 0)
        self.status = 409
        self.collector.state['queue'][0]['retryAt'] = 0
        self.collector.delivery()
        self.assertEqual(self.collector.state['queue'], [])
        self.assertEqual(self.collector.state['dropped'], 1)

    def test_a_socket_of_another_account_gets_no_token(self):
        with mock.patch.object(runtime, 'RELAY_OWNER', os.getuid() + 1):
            self.deliver()
        self.assert_kept_without_sending()

    def test_a_peer_that_is_not_the_owner_gets_no_token(self):
        # The path checks pass, but the kernel reports another account
        # behind the listening socket.
        forged = struct.pack('iII', 1, os.getuid() + 1, 0)
        with mock.patch.object(runtime.socket.socket, 'getsockopt', return_value=forged):
            self.deliver()
        self.assert_kept_without_sending()

    def test_a_directory_others_can_write_is_refused(self):
        os.chmod(self.relay_dir, 0o777)
        self.deliver()
        self.assert_kept_without_sending()

    def test_a_missing_relay_keeps_the_item(self):
        self.server.server_close()
        os.unlink(self.socket)
        self.deliver()
        self.assert_kept_without_sending()


class IntegrityTests(unittest.TestCase):
    """Explaining AIDE differences: databases in AIDE's own text format, a
    fake package database and records as LCM's root programs write them."""

    SPEC = '@@db_spec name lname perm uid gid size ctime mtime inode lcount attr sha256 '

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for name in ('expected', 'acceptances', 'aide', 'files'):
            (self.root / name).mkdir()
        self.database = self.root / 'aide/aide.db'
        self.candidate = self.root / 'aide/aide.db.new'
        self.settings = self.root / 'integrity.json'
        self.settings.write_text(json.dumps({'version': 1, 'accept': True}))
        self.inode = 100

    @staticmethod
    def b64(content: bytes) -> str:
        return base64.b64encode(hashlib.sha256(content).digest()).decode()

    def line(self, path, content=None, perm='100644', uid=0, gid=0, link='0', when='MQ=='):
        self.inode += 1
        digest = self.b64(content) if content is not None else '0'
        return ' '.join([path.replace(' ', '%20'), link, perm, str(uid), str(gid), '1', when, when, str(self.inode), '1', '3', digest])

    def write(self, target, lines):
        target.write_text('\n'.join(['@@begin_db', '# generated', self.SPEC, *lines, '@@end_db', '']))

    def record(self, path, **fields):
        name = hashlib.sha256(path.encode()).hexdigest() + '.json'
        (self.root / 'expected' / name).write_text(json.dumps(dict(fields, version=1, path=path, writer='test')))

    def packages(self, files):
        """A package database owning files: {path: content the package shipped}."""
        for path, content in files.items():
            target = self.root / 'files' / path.lstrip('/')
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                target.write_bytes(content)
        md5sums = self.root / 'pkg.md5sums'
        md5sums.write_text(''.join('{}  {}\n'.format(hashlib.md5(content).hexdigest(), path.lstrip('/'))
                                   for path, content in files.items() if not path.startswith('/etc/')))

        def run(argv):
            if argv[1] == '-S':
                if argv[-1] not in files:
                    raise runtime.subprocess.CalledProcessError(1, argv)
                return 'pkg:amd64: {}\n'.format(argv[-1])
            if argv[1] == '-W':
                return ''.join(' {} {}\n'.format(path, hashlib.md5(content).hexdigest())
                               for path, content in files.items() if path.startswith('/etc/'))
            return '/pkg.md5sums\n'
        database = runtime.Packages(run, self.root)
        real = database.content
        database.content = lambda path: real('files/' + path.lstrip('/'))
        return database

    def run_check(self, packages=None):
        result = {'runId': '1700000000000000000', 'result': 'changed'}
        runtime.explain_run(result, self.database, self.candidate, settings=self.settings,
                            expected=self.root / 'expected', acceptances=self.root / 'acceptances',
                            packages=packages or self.packages({}))
        return result

    def test_database_is_parsed_strictly(self):
        self.write(self.database, [self.line('/etc/a b', b'x'), self.line('/etc/link', link='a%20b', perm='120777')])
        entries = runtime.parse_database(self.database)
        self.assertEqual(set(entries), {'/etc/a b', '/etc/link'})
        self.assertEqual(runtime.entry_digest(entries['/etc/a b']), hashlib.sha256(b'x').hexdigest())
        for broken in (['/etc/a 0 100644'], [self.line('/etc/a', b'x'), self.line('/etc/a', b'y')], ['@@unknown x']):
            self.write(self.database, broken)
            with self.assertRaises(ValueError):
                runtime.parse_database(self.database)
        self.database.write_text('@@begin_db\n/etc/a 0 100644 0 0 1 MQ== MQ== 1 1 3 0\n@@end_db\n')
        with self.assertRaises(ValueError):
            runtime.parse_database(self.database)

    def test_lcm_and_package_changes_advance_the_baseline(self):
        self.write(self.database, [self.line('/usr/local/bin/lcm', b'old', perm='100755'), self.line('/etc/cron.d', perm='40755'),
                                   self.line('/usr/bin/python3.12', b'py1', perm='100755'), self.line('/etc/gone', b'g')])
        new = [self.line('/usr/local/bin/lcm', b'new', perm='100755'), self.line('/etc/cron.d', perm='40755', when='Mg=='),
               self.line('/usr/bin/python3.12', b'py2', perm='100755'), self.line('/etc/nginx/site', b'site')]
        self.write(self.candidate, new)
        self.record('/usr/local/bin/lcm', kind='file', sha256=hashlib.sha256(b'new').hexdigest(), mode=0o755, uid=0, gid=0)
        self.record('/etc/nginx/site', kind='file', sha256=hashlib.sha256(b'site').hexdigest(), mode=0o644, uid=0, gid=0)
        self.record('/etc/gone', kind='removed')
        before = self.database.read_bytes()
        result = self.run_check(self.packages({'/usr/bin/python3.12': b'py2'}))
        self.assertEqual(result['result'], 'accepted')
        self.assertEqual((result['explained'], result['unexplained'], result['paths']), ({'same': 1, 'lcm': 3, 'package': 1}, 0, []))
        self.assertEqual(result['explainedPaths'], ['lcm:/etc/gone', 'lcm:/etc/nginx/site', 'package:/usr/bin/python3.12', 'lcm:/usr/local/bin/lcm'])
        self.assertEqual(runtime.parse_database(self.database)['/usr/local/bin/lcm']['sha256'], self.b64(b'new'))
        self.assertEqual((self.root / 'aide/aide.db.previous').read_bytes(), before)
        self.assertEqual(stat.S_IMODE(self.database.stat().st_mode), 0o600)
        accepted = json.loads((self.root / 'acceptances/1700000000000000000.json').read_text())
        self.assertEqual(accepted['baselineDigest'], result['baselineDigest'])
        self.assertEqual(accepted['previousDigest'], hashlib.sha256(before).hexdigest())
        self.assertEqual({row['path']: (row['change'], row['source']) for row in accepted['entries']},
                         {'/usr/local/bin/lcm': ('changed', 'lcm'), '/etc/cron.d': ('changed', 'same'),
                          '/usr/bin/python3.12': ('changed', 'package'), '/etc/nginx/site': ('added', 'lcm'),
                          '/etc/gone': ('removed', 'lcm')})

    def test_one_unexplained_change_keeps_the_baseline(self):
        self.write(self.database, [self.line('/usr/local/bin/lcm', b'old', perm='100755'), self.line('/etc/app/env', b'a')])
        self.write(self.candidate, [self.line('/usr/local/bin/lcm', b'new', perm='100755'), self.line('/etc/app/env', b'b'),
                                    self.line('/etc/app/env.bak', b'a'), self.line('/etc/odd name', b'z')])
        self.record('/usr/local/bin/lcm', kind='file', sha256=hashlib.sha256(b'new').hexdigest(), mode=0o755, uid=0, gid=0)
        before = self.database.read_bytes()
        result = self.run_check()
        self.assertEqual((result['result'], result['unexplained'], result['explained']['lcm']), ('changed', 3, 1))
        # Only plain paths are named in a report.
        self.assertEqual(result['paths'], ['/etc/app/env', '/etc/app/env.bak'])
        self.assertEqual(self.database.read_bytes(), before)
        self.assertEqual(os.listdir(self.root / 'acceptances'), [])
        self.assertNotIn('baselineDigest', result)

    def test_a_record_must_match_content_owner_and_mode(self):
        digest = hashlib.sha256(b'new').hexdigest()
        cases = [
            (dict(kind='file', sha256=hashlib.sha256(b'other').hexdigest(), mode=0o755, uid=0, gid=0), {}),
            (dict(kind='file', sha256=digest, mode=0o755, uid=0, gid=0), {'perm': '104755'}),
            (dict(kind='file', sha256=digest, mode=0o755, uid=0, gid=0), {'uid': 1000}),
            (dict(kind='file', sha256=digest, mode=0o755, uid=0, gid=0), {'perm': '120777', 'link': '/tmp/x'}),
            (dict(kind='removed'), {}),
            (dict(kind='file', sha256='', mode=0o755, uid=0, gid=0), {}),
        ]
        for record, changed in cases:
            with self.subTest(record=record, changed=changed):
                self.write(self.database, [self.line('/usr/local/bin/lcm', b'old', perm='100755')])
                self.write(self.candidate, [self.line('/usr/local/bin/lcm', b'new', **dict({'perm': '100755'}, **changed))])
                self.record('/usr/local/bin/lcm', **record)
                self.assertEqual(self.run_check()['result'], 'changed')
        # A record stored under another path's name explains nothing.
        self.write(self.candidate, [self.line('/usr/local/bin/lcm', b'new', perm='100755')])
        for name in os.listdir(self.root / 'expected'):
            os.unlink(self.root / 'expected' / name)
        (self.root / 'expected' / (hashlib.sha256(b'/etc/other').hexdigest() + '.json')).write_text(json.dumps(
            {'path': '/usr/local/bin/lcm', 'kind': 'file', 'sha256': digest, 'mode': 0o755, 'uid': 0, 'gid': 0}))
        self.assertEqual(self.run_check()['result'], 'changed')

    def test_links_and_directories_follow_their_records(self):
        self.write(self.database, [])
        self.write(self.candidate, [self.line('/etc/systemd/system/a.wants', perm='40755'),
                                    self.line('/etc/systemd/system/a.wants/b.service', perm='120777', link='/etc/systemd/system/b.service')])
        self.record('/etc/systemd/system/a.wants', kind='dir', mode=0o755, uid=0, gid=0)
        self.record('/etc/systemd/system/a.wants/b.service', kind='link', link='/etc/systemd/system/b.service')
        self.assertEqual(self.run_check()['result'], 'accepted')
        self.write(self.candidate, [self.line('/etc/systemd/system/a.wants', perm='40755'),
                                    self.line('/etc/systemd/system/a.wants/b.service', perm='120777', link='/tmp/evil')])
        result = self.run_check()
        self.assertEqual((result['result'], result['paths']), ('changed', ['/etc/systemd/system/a.wants/b.service']))

    def test_package_files_need_the_recorded_content_and_safe_ownership(self):
        shipped = {'/usr/sbin/sshd': b'sshd2', '/etc/cron.d/certbot': b'cron2'}
        base = [self.line('/usr/sbin/sshd', b'sshd1', perm='100755')]
        cases = [
            ([self.line('/usr/sbin/sshd', b'sshd2', perm='100755'), self.line('/etc/cron.d/certbot', b'cron2')], 'accepted'),
            # The content differs from what the package shipped.
            ([self.line('/usr/sbin/sshd', b'trojan', perm='100755')], 'changed'),
            # The mode changed along with the content.
            ([self.line('/usr/sbin/sshd', b'sshd2', perm='104755')], 'changed'),
            # A new file that others can write.
            ([self.line('/usr/sbin/sshd', b'sshd1', perm='100755'), self.line('/etc/cron.d/certbot', b'cron2', perm='100666')], 'changed'),
            # A file no package owns.
            ([self.line('/usr/sbin/sshd', b'sshd1', perm='100755'), self.line('/etc/cron.d/mine', b'job')], 'changed'),
        ]
        for lines, want in cases:
            with self.subTest(lines=lines):
                self.write(self.database, base)
                self.write(self.candidate, lines)
                self.assertEqual(self.run_check(self.packages(shipped))['result'], want)
        # The file on disk is no longer what AIDE scanned.
        self.write(self.database, base)
        self.write(self.candidate, [self.line('/usr/sbin/sshd', b'sshd2', perm='100755')])
        packages = self.packages(shipped)
        (self.root / 'files/usr/sbin/sshd').write_bytes(b'swapped')
        self.assertEqual(self.run_check(packages)['result'], 'changed')

    def test_package_directories_are_explained_only_when_new(self):
        self.write(self.database, [self.line('/etc/nginx', perm='40755')])
        self.write(self.candidate, [self.line('/etc/nginx', perm='40755'), self.line('/etc/nginx/snippets', perm='40755')])
        self.assertEqual(self.run_check(self.packages({'/etc/nginx/snippets': b''}))['result'], 'accepted')
        self.write(self.database, [self.line('/etc/nginx', perm='40755')])
        self.write(self.candidate, [self.line('/etc/nginx', perm='40777')])
        self.assertEqual(self.run_check(self.packages({'/etc/nginx': b''}))['result'], 'changed')

    def test_settings_decide_whether_the_baseline_advances(self):
        for settings in ('{"version":1,"accept":false}', 'not json', '{"version":2,"accept":true}', None):
            with self.subTest(settings=settings):
                self.write(self.database, [self.line('/etc/cron.d', perm='40755')])
                self.write(self.candidate, [self.line('/etc/cron.d', perm='40755', when='Mg==')])
                if settings is None:
                    self.settings.unlink()
                else:
                    self.settings.write_text(settings)
                before = self.database.read_bytes()
                result = self.run_check()
                self.assertEqual((result['result'], result['unexplained']), ('explained', 0))
                self.assertEqual(self.database.read_bytes(), before)

    def test_an_unreadable_database_explains_nothing(self):
        self.write(self.database, [self.line('/etc/a', b'x')])
        self.candidate.write_text('@@begin_db\ngarbage\n')
        result = self.run_check()
        self.assertEqual(result['result'], 'changed')
        self.assertNotIn('explained', result)

    def test_old_acceptances_are_pruned(self):
        with mock.patch.object(runtime, 'KEEP_ACCEPTANCES', 2):
            for run in range(4):
                self.write(self.database, [self.line('/etc/cron.d', perm='40755', when='MQ==')])
                self.write(self.candidate, [self.line('/etc/cron.d', perm='40755', when='Mg==')])
                result = {'runId': str(1700000000000000000 + run), 'result': 'changed'}
                runtime.explain_run(result, self.database, self.candidate, settings=self.settings,
                                    expected=self.root / 'expected', acceptances=self.root / 'acceptances',
                                    packages=self.packages({}))
        self.assertEqual(sorted(os.listdir(self.root / 'acceptances')), ['1700000000000000002.json', '1700000000000000003.json'])

    def test_report_names_few_plain_paths(self):
        paths = ['/etc/a{}'.format(number) for number in range(30)] + ['/etc/has space', '/etc/' + 'x' * 400]
        listed = runtime.report_paths(paths)
        self.assertEqual(listed, paths[:10])
        row = {'explained': {'same': 1, 'lcm': 2, 'package': 3}, 'unexplained': 32, 'paths': listed}
        self.assertEqual(runtime.integrity_summary(row),
                         '; unexplained=32; explained: same=1, lcm=2, package=3; paths=' + ','.join(listed))
        self.assertEqual(runtime.integrity_summary({'result': 'changed'}), '')
        forged = dict(row, paths=['/etc/a; result=clean'])
        self.assertEqual(runtime.integrity_summary(forged), '; unexplained=32; explained: same=1, lcm=2, package=3')
        forged = dict(row, unexplained='many', explainedPaths=['root:/etc/a', 'lcm:/etc/b'])
        self.assertEqual(runtime.integrity_summary(forged), '; unexplained=0; explained: same=1, lcm=2, package=3')


class RootHelperTests(unittest.TestCase):
    def test_privileged_helpers_reject_collector_owned_ancestor(self):
        def metadata(path):
            return SimpleNamespace(st_mode=0o40700 if path.name == 'collector' else 0o40755,
                                   st_uid=1000 if path.name == 'collector' else 0)
        with mock.patch.object(Path, 'lstat', autospec=True, side_effect=metadata):
            with self.assertRaises(ValueError):
                runtime.trusted_root_path(Path('/var/lib/workstation-security/collector/forged'))

    def test_root_output_rejects_symlink_without_truncating_target(self):
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / 'target'
            target.write_bytes(b'protected original')
            output = Path(temporary) / 'output'
            output.symlink_to(target)
            with mock.patch.object(runtime, 'trusted_root_path'):
                with self.assertRaises(OSError):
                    runtime.protected_root_file(output)
            self.assertEqual(target.read_bytes(), b'protected original')

    def test_atomic_json_replaces_symlink_without_following_it(self):
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / 'target'
            target.write_bytes(b'protected original')
            output = Path(temporary) / 'output'
            output.symlink_to(target)
            runtime.atomic_json(output, {'sanitized': True})
            self.assertFalse(output.is_symlink())
            self.assertEqual(target.read_bytes(), b'protected original')

    def test_collector_status_only_exports_fixed_fields(self):
        raw = {'queued': 4, 'dropped': 0, 'observedAt': runtime.stamp(), 'lastDelivery': None,
               'deliveryError': 'SECRET-TOKEN', 'auths': {'registry': {'auth': 'SECRET-DOCKER'}},
               'health': {'input:nginx': {'problem': False, 'detail': 'SECRET-LOG'},
                          'SECRET-KEY': {'problem': True}}}
        safe = runtime.sanitized_status(raw)
        self.assertEqual(set(safe), {'queued', 'dropped', 'observedAt', 'lastDelivery', 'deliveryError', 'health'})
        self.assertNotIn('SECRET', json.dumps(safe))
        self.assertEqual(safe['health'], {'input:nginx': {'problem': False}})

    def test_collector_status_rejects_final_symlink(self):
        with tempfile.TemporaryDirectory() as temporary:
            state = Path(temporary) / 'collector'
            state.mkdir(mode=0o700)
            secret = Path(temporary) / 'root-only.json'
            secret.write_text('{"auths":{"registry":{"auth":"SECRET"}}}')
            (state / 'status.json').symlink_to(secret)
            with mock.patch.object(runtime, 'trusted_root_path'):
                with self.assertRaises(OSError):
                    runtime.collector_status(state)

    def test_collector_status_rejects_fifo_without_blocking(self):
        with tempfile.TemporaryDirectory() as temporary:
            state = Path(temporary) / 'collector'
            state.mkdir(mode=0o700)
            os.mkfifo(state / 'status.json', 0o600)
            with mock.patch.object(runtime, 'trusted_root_path'):
                with self.assertRaises(ValueError):
                    runtime.collector_status(state)


if __name__ == '__main__':
    unittest.main()
