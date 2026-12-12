import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { Dialog } from '../components/Dialog';
import { Button, Card, CopyText, Empty, ErrorNote, Field, Input, Loading, PageHeader } from '../components/ui';
import { API_URL, api, type ApiKey } from '../lib/api';
import { relativeTime } from '../lib/format';

export function ApiKeysPage() {
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => api.get<{ data: ApiKey[] }>('/v1/api-keys').then((r) => r.data),
  });
  const create = useMutation({
    mutationFn: () => api.post<{ data: ApiKey & { key: string } }>('/v1/api-keys', { name }),
    onSuccess: (r) => {
      setCreating(false);
      setName('');
      setNewKey(r.data.key);
      void qc.invalidateQueries({ queryKey: ['api-keys'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/v1/api-keys/${id}`),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: ['api-keys'] });
    },
  });

  return (
    <>
      <PageHeader
        title="API keys"
        subtitle="Your backend uses these to send events. Keys are stored hashed and shown only once."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            New key
          </Button>
        }
      />

      <Card>
        {isLoading ? (
          <Loading />
        ) : data?.length === 0 ? (
          <Empty icon={<KeyRound className="size-8" />} title="No API keys yet">
            Create one to send events from your own services.
          </Empty>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-line text-[12.5px] text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Key</th>
                <th className="px-4 py-2.5 font-medium">Last used</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data?.map((k) => (
                <tr key={k.id} className={k.revokedAt ? 'opacity-50' : undefined}>
                  <td className="px-4 py-3">{k.name}</td>
                  <td className="px-4 py-3 font-mono text-[12.5px] text-muted">{k.prefix}••••</td>
                  <td className="px-4 py-3 text-[13px] text-muted">{k.lastUsedAt ? relativeTime(k.lastUsedAt) : 'never'}</td>
                  <td className="px-4 py-3 text-[13px] text-muted">{relativeTime(k.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    {k.revokedAt ? (
                      <span className="text-[13px] text-faint">revoked</span>
                    ) : (
                      <Button size="sm" variant="danger" onClick={() => setRevoking(k)}>
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New API key"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
              Create key
            </Button>
          </>
        }
      >
        <Field label="Name" hint="Where this key is used, e.g. Billing service">
          <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create.mutate()} />
        </Field>
        <ErrorNote error={create.error} />
      </Dialog>

      <Dialog
        open={Boolean(newKey)}
        onClose={() => setNewKey(null)}
        title="Copy your API key now"
        footer={
          <Button variant="primary" data-autofocus onClick={() => setNewKey(null)}>
            I've copied it
          </Button>
        }
      >
        <p className="text-muted">This is the only time it's shown. Only a hash is stored.</p>
        {newKey && <CopyText value={newKey} className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 text-ink" />}
        <pre className="overflow-x-auto rounded-lg border border-line bg-bg p-3 font-mono text-[12px] text-muted">
          {`curl -X POST ${API_URL}/v1/events \\
  -H "Authorization: Bearer ${newKey ?? ''}" \\
  -H "Idempotency-Key: order-1042-paid" \\
  -H "Content-Type: application/json" \\
  -d '{"type":"payment.succeeded","payload":{"amount":4200}}'`}
        </pre>
      </Dialog>

      <Dialog
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title={`Revoke "${revoking?.name}"?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={revoke.isPending} onClick={() => revoking && revoke.mutate(revoking.id)}>
              Revoke key
            </Button>
          </>
        }
      >
        <p className="text-muted">Requests using this key will fail with 401 immediately. This can't be undone.</p>
        <ErrorNote error={revoke.error} />
      </Dialog>
    </>
  );
}
