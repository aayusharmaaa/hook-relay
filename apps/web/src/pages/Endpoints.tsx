import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Radio } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Dialog } from '../components/Dialog';
import { Button, Card, CopyText, Empty, ErrorNote, Field, Input, Loading, PageHeader, StatusPill } from '../components/ui';
import { API_URL, api, type Endpoint } from '../lib/api';
import { percent, relativeTime } from '../lib/format';

export function EndpointsPage() {
  const [creating, setCreating] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<{ id: string; secret: string } | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api.get<{ data: Endpoint[] }>('/v1/endpoints').then((r) => r.data),
    refetchInterval: 4000,
  });

  return (
    <>
      <PageHeader
        title="Endpoints"
        subtitle="URLs that receive your events. Each has its own signing secret, retry state and circuit breaker."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            New endpoint
          </Button>
        }
      />

      {isLoading ? (
        <Loading />
      ) : data?.length === 0 ? (
        <Card>
          <Empty icon={<Radio className="size-8" />} title="No endpoints yet">
            <p>Add one here, or from your terminal:</p>
            <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-bg p-3 text-left font-mono text-[12px] text-ink">
              {`curl -X POST ${API_URL}/v1/endpoints \\
  -H "Authorization: Bearer $HOOKRELAY_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/webhooks","eventTypes":["payment.*"]}'`}
            </pre>
          </Empty>
        </Card>
      ) : (
        <Card>
          <table className="w-full text-left">
            <thead className="border-b border-line text-[12.5px] text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">URL</th>
                <th className="px-4 py-2.5 font-medium">Events</th>
                <th className="px-4 py-2.5 font-medium">Success, 24h</th>
                <th className="px-4 py-2.5 font-medium">Queued</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data?.map((ep) => (
                <tr key={ep.id} className="hover:bg-surface-2">
                  <td className="max-w-72 px-4 py-3">
                    <Link to={`/endpoints/${ep.id}`} className="block truncate font-mono text-[12.5px] hover:text-accent">
                      {ep.url}
                    </Link>
                    <p className="mt-0.5 truncate text-[12.5px] text-faint">
                      {ep.description || `Added ${relativeTime(ep.createdAt)}`}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-muted">{ep.eventTypes.join(', ')}</td>
                  <td className="px-4 py-3">{percent(ep.health?.successRate24h ?? null)}</td>
                  <td className="px-4 py-3">
                    {ep.health?.backlog ?? 0}
                    {(ep.health?.dead ?? 0) > 0 && <span className="ml-2 text-[12.5px] text-bad">{ep.health?.dead} dead</span>}
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={ep.status !== 'active' ? ep.status : ep.circuit.state} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <CreateEndpointDialog open={creating} onClose={() => setCreating(false)} onCreated={(r) => setCreatedSecret(r)} />
      <SecretOnceDialog value={createdSecret} onClose={() => setCreatedSecret(null)} />
    </>
  );
}

function CreateEndpointDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (r: { id: string; secret: string }) => void;
}) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [types, setTypes] = useState('*');

  const create = useMutation({
    mutationFn: () =>
      api.post<{ data: Endpoint & { secret: string } }>('/v1/endpoints', {
        url,
        description,
        eventTypes: types
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['endpoints'] });
      onClose();
      setUrl('');
      setDescription('');
      setTypes('*');
      onCreated({ id: r.data.id, secret: r.data.secret });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New endpoint"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
            Create endpoint
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="URL" hint="Must be https. Private and internal addresses are blocked.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/webhooks" required />
        </Field>
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Billing service" />
        </Field>
        <Field label="Event types" hint={<>Comma-separated. Use * for all, or a prefix like payment.*</>}>
          <Input value={types} onChange={(e) => setTypes(e.target.value)} className="font-mono text-[13px]" />
        </Field>
        <ErrorNote error={create.error} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function SecretOnceDialog({ value, onClose }: { value: { id: string; secret: string } | null; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <Dialog
      open={Boolean(value)}
      onClose={onClose}
      title="Endpoint created"
      footer={
        <Button
          variant="primary"
          data-autofocus
          onClick={() => {
            onClose();
            if (value) navigate(`/endpoints/${value.id}`);
          }}
        >
          Done
        </Button>
      }
    >
      <p className="text-muted">
        Use this secret to verify the webhook-signature header on every request. You can reveal it again on the endpoint page.
      </p>
      {value && <CopyText value={value.secret} className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 text-ink" />}
    </Dialog>
  );
}
