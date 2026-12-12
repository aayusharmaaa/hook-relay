import { useInfiniteQuery } from '@tanstack/react-query';
import { Inbox, Search } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Segmented } from '../components/Segmented';
import { Button, Card, Empty, Input, Loading, PageHeader, StatusDot } from '../components/ui';
import { api, type DeliveryStatus, type EventSummary, type Page } from '../lib/api';
import { absoluteTime, relativeTime, shortId, useNow } from '../lib/format';

type Filter = 'all' | DeliveryStatus;

export function EventsPage() {
  const now = useNow(5000);
  const [status, setStatus] = useState<Filter>('all');
  const [type, setType] = useState('');

  const query = useInfiniteQuery({
    queryKey: ['events', status, type],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '25' });
      if (status !== 'all') params.set('status', status);
      if (type.trim()) params.set('type', type.trim());
      if (pageParam) params.set('cursor', pageParam);
      return api.get<Page<EventSummary>>(`/v1/events?${params}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 3000,
  });
  const events = query.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <>
      <PageHeader title="Events" subtitle="Everything your apps sent, and where each event is in delivery." />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented<Filter>
          label="Filter by delivery status"
          size="sm"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All' },
            { value: 'pending', label: 'Pending' },
            { value: 'retrying', label: 'Retrying', tone: 'warn' },
            { value: 'succeeded', label: 'Succeeded', tone: 'ok' },
            { value: 'dead', label: 'Dead', tone: 'bad' },
          ]}
        />
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-faint" />
          <Input
            aria-label="Filter by event type"
            placeholder="payment.succeeded"
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="h-9 w-64 pl-8 font-mono text-[13px]"
          />
        </div>
      </div>

      <Card>
        {query.isLoading ? (
          <Loading />
        ) : events.length === 0 ? (
          <Empty icon={<Inbox className="size-8" />} title="No events match">
            Send one with <span className="font-mono text-ink">POST /v1/events</span>, or fire a burst from the Chaos receiver
            page.
          </Empty>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-line text-[12.5px] text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Event</th>
                <th className="px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">Deliveries</th>
                <th className="px-4 py-2.5 text-right font-medium">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {events.map((e) => (
                <tr key={e.id} className="group hover:bg-surface-2">
                  <td className="px-4 py-2.5">
                    <Link to={`/events/${e.id}`} className="font-mono text-[12.5px] text-muted group-hover:text-accent">
                      {shortId(e.id)}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[12.5px]">
                    <Link to={`/events/${e.id}`}>{e.type}</Link>
                  </td>
                  <td className="px-4 py-2.5">
                    {e.deliveryStatuses.length === 0 ? (
                      <span className="text-[12.5px] text-faint">no matching endpoint</span>
                    ) : (
                      <span className="flex items-center gap-1">
                        {e.deliveryStatuses.map((s, i) => (
                          <StatusDot key={i} status={s} />
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="tabular px-4 py-2.5 text-right text-[12.5px] text-muted" title={absoluteTime(e.createdAt)}>
                    {relativeTime(e.createdAt, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {query.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
