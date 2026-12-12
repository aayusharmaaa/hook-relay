import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Link } from 'react-router';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Empty, Kpi, Loading, StatusPill } from '../components/ui';
import { api, type Delivery, type Endpoint, type Overview, type Page } from '../lib/api';
import { clockTime, countdown, number, percent, relativeTime, useNow } from '../lib/format';

const colors = { succeeded: '#3FB950', retried: '#D29922', failed: '#F85149' };

export function OverviewPage() {
  const now = useNow();
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<{ data: Overview }>('/v1/stats/overview').then((r) => r.data),
    refetchInterval: 2000,
  });
  const endpoints = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api.get<{ data: Endpoint[] }>('/v1/endpoints').then((r) => r.data),
    refetchInterval: 4000,
  });
  const feed = useQuery({
    queryKey: ['deliveries', 'feed'],
    queryFn: () => api.get<Page<Delivery>>('/v1/deliveries?limit=12').then((r) => r.data),
    refetchInterval: 2000,
  });

  if (overview.isLoading) return <Loading />;
  const o = overview.data;
  if (!o) return null;

  const rate = o.successRate24h;
  return (
    <>
      <h1 className="mb-6 text-[22px] font-semibold">Overview</h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Events, last 24h" value={number(o.events24h)} hint={`${number(o.attempts24h)} delivery attempts`} />
        <Kpi
          label="Attempt success rate"
          value={percent(rate)}
          tone={rate === null ? undefined : rate > 0.95 ? 'ok' : rate > 0.8 ? 'warn' : 'bad'}
          hint="First try and retries, last 24h"
        />
        <Kpi
          label="p95 delivery latency"
          value={o.p95LatencyMs === null ? '—' : `${number(o.p95LatencyMs)} ms`}
          hint="Successful attempts"
        />
        <Kpi
          label="Dead letters"
          value={number(o.deliveries.dead)}
          tone={o.deliveries.dead > 0 ? 'bad' : undefined}
          hint={
            <span>
              {o.deliveries.retrying} retrying · {o.deliveries.pending + o.deliveries.inFlight} queued
            </span>
          }
        />
      </div>

      <Card className="mt-4" title="Delivery attempts per minute, last hour">
        <div className="h-56 px-2 pt-4 pb-2">
          <ResponsiveContainer>
            <AreaChart data={o.throughput} margin={{ left: -16, right: 12 }}>
              <CartesianGrid stroke="#222831" vertical={false} />
              <XAxis
                dataKey="minute"
                tickFormatter={(v: string) => clockTime(v).slice(0, 5)}
                stroke="#5C6670"
                fontSize={11.5}
                tickLine={false}
                axisLine={false}
                minTickGap={40}
              />
              <YAxis stroke="#5C6670" fontSize={11.5} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip
                contentStyle={{ background: '#171C22', border: '1px solid #2D3540', borderRadius: 8, fontSize: 12.5 }}
                labelFormatter={(v: string) => clockTime(v)}
              />
              {(['succeeded', 'retried', 'failed'] as const).map((k) => (
                <Area
                  key={k}
                  type="monotone"
                  dataKey={k}
                  stackId="1"
                  stroke={colors[k]}
                  fill={colors[k]}
                  fillOpacity={0.18}
                  strokeWidth={1.5}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <div className="flex gap-4 border-t border-line px-4 py-2.5 text-[12.5px] text-muted">
          {Object.entries(colors).map(([k, c]) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-sm" style={{ background: c }} />
              {k}
            </span>
          ))}
        </div>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <Card
          className="lg:col-span-2"
          title="Endpoint health"
          action={
            <Link to="/endpoints" className="text-[12.5px] text-accent">
              All endpoints
            </Link>
          }
        >
          {endpoints.data?.length === 0 ? (
            <Empty title="No endpoints yet">
              <Link to="/chaos" className="text-accent">
                Connect the demo receiver
              </Link>{' '}
              to see deliveries flow.
            </Empty>
          ) : (
            <ul className="divide-y divide-line">
              {endpoints.data?.map((ep) => (
                <li key={ep.id}>
                  <Link to={`/endpoints/${ep.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-[12.5px]">{ep.url}</p>
                      <p className="mt-0.5 text-[12.5px] text-faint">
                        {percent(ep.health?.successRate24h ?? null)} success · {ep.health?.backlog ?? 0} queued
                      </p>
                    </div>
                    <StatusPill status={ep.status !== 'active' ? ep.status : ep.circuit.state} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          className="lg:col-span-3"
          title="Live deliveries"
          action={
            <Link to="/events" className="text-[12.5px] text-accent">
              All events
            </Link>
          }
        >
          {feed.data?.length === 0 ? (
            <Empty title="Nothing delivered yet">Events you send appear here as they're delivered.</Empty>
          ) : (
            <ul className="divide-y divide-line">
              <AnimatePresence initial={false}>
                {feed.data?.map((d) => (
                  <motion.li
                    key={d.id}
                    layout
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ type: 'spring', bounce: 0, duration: 0.35 }}
                  >
                    <Link to={`/events/${d.eventId}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2">
                      <span className="w-24 shrink-0">
                        <StatusPill status={d.status} />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{d.eventType}</span>
                      <span className="hidden truncate text-[12.5px] text-faint sm:block sm:max-w-48">{d.endpointUrl}</span>
                      <span className="tabular w-28 shrink-0 text-right text-[12.5px] text-muted">
                        {d.status === 'retrying' ? `next ${countdown(d.nextAttemptAt, now)}` : relativeTime(d.updatedAt, now)}
                      </span>
                    </Link>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
