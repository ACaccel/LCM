import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { client, unwrap, yamlBody } from "../api/client";
import { qk } from "../api/queries";
import type { ResourceType, ResourceTypeName } from "../api/types";
import { Dialog } from "../components/dialog";
import { useToast } from "../components/toast";
import { ErrorBox, Field } from "../components/ui";
import { ValidationReport } from "../components/validation";
import { YamlEditor } from "../components/yaml-editor-lazy";
import { resourceSkeleton } from "../lib/templates";
import { s } from "../strings";

/**
 * The advanced way in: pick a type and adapter from `/resource-types`, then
 * edit the document as YAML and let the server validate it. Nothing about the
 * config fields is decided here.
 */
export function ImportYamlDialog({ types, initialType, onClose }: { types: ResourceType[]; initialType: ResourceTypeName | undefined; onClose: () => void }) {
  const first = types.find((t) => t.type === initialType) ?? types[0];
  const [type, setType] = useState<ResourceTypeName | undefined>(first?.type);
  const [adapter, setAdapter] = useState(first?.adapters[0] ?? "");
  const [text, setText] = useState<string | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const descriptor = types.find((t) => t.type === type);

  const validate = useMutation({
    mutationFn: () => unwrap(client.POST("/validate", { body: (text ?? "") as never, ...yamlBody })),
  });
  const create = useMutation({
    mutationFn: () => unwrap(client.POST("/resources", { body: (text ?? "") as never, ...yamlBody })),
    onSuccess: (doc) => {
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
      toast.success(s.resources.created);
      onClose();
      void navigate(`/resources/${encodeURIComponent(doc.name)}`);
    },
  });

  function pickType(next: string) {
    const t = types.find((x) => x.type === next);
    setType(t?.type);
    setAdapter(t?.adapters[0] ?? "");
  }

  const editing = text !== null;
  return (
    <Dialog
      title={s.resources.createTitle}
      wide
      onClose={onClose}
      dirty={editing || type !== first?.type || adapter !== (first?.adapters[0] ?? "")}
      pending={create.isPending}
      footer={
        <>
          {editing && (
            <button
              type="button"
              className="btn push-left"
              onClick={() => {
                setText(null);
                validate.reset();
                create.reset();
              }}
            >
              {s.common.back}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          {editing ? (
            <>
              <button type="button" className="btn" disabled={validate.isPending} onClick={() => validate.mutate()}>
                {s.resources.validate}
              </button>
              <button type="button" className="btn primary" disabled={create.isPending} onClick={() => create.mutate()}>
                {s.common.create}
              </button>
            </>
          ) : (
            <button type="button" className="btn primary" disabled={!descriptor || !adapter} onClick={() => descriptor && setText(resourceSkeleton(descriptor.type, adapter, descriptor.needsConnection))}>
              {s.common.next}
            </button>
          )}
        </>
      }
    >
      {editing ? (
        <div className="stack">
          {descriptor?.needsConnection && <p className="meta">{s.resources.connectionHelp}</p>}
          <YamlEditor value={text} onChange={setText} ariaLabel={s.common.resourceYaml} />
          {validate.data && <ValidationReport {...validate.data} />}
          <ErrorBox error={validate.error ?? create.error} />
        </div>
      ) : (
        <div className="stack">
          <Field label={s.resources.chooseType} htmlFor="new-type" hint={descriptor?.description}>
            <select id="new-type" value={type ?? ""} onChange={(e) => pickType(e.target.value)} data-autofocus>
              {types.map((t) => (
                <option key={t.type} value={t.type}>
                  {s.resourceType[t.type]} ({t.type})
                </option>
              ))}
            </select>
          </Field>
          <Field label={s.resources.chooseAdapter} htmlFor="new-adapter">
            <select id="new-adapter" value={adapter} onChange={(e) => setAdapter(e.target.value)}>
              {(descriptor?.adapters ?? []).map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </Dialog>
  );
}
