import {
  ArrowRight,
  Clock3,
  FileSearch,
  FlaskConical,
  Fingerprint,
  GitBranch,
  KeyRound,
  Layers,
  LockKeyhole,
  RotateCcw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Logo } from '../components/Layout';
import { DeliverySimulator } from '../components/landing/DeliverySimulator';
import { cx } from '../components/ui';
import { useAuth } from '../lib/auth';

const REPO = 'https://github.com/aayusharmaaa/hook-relay';

/** Critically damped: things settle, they don't bounce. */
const settle = { type: 'spring', bounce: 0, duration: 0.6 } as const;

function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-80px' }}
      transition={{ ...settle, delay }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

const features = [
  {
    icon: Fingerprint,
    title: 'Idempotent ingest',
    body: 'Send with an Idempotency-Key. A repeat returns the original event; the same key with a different body is rejected with 409.',
  },
  {
    icon: Layers,
    title: 'Safe concurrent workers',
    body: 'Workers claim deliveries with one atomic update and a 30-second lease. A crashed worker’s job is picked up when its lease expires.',
  },
  {
    icon: Clock3,
    title: 'Retries with full jitter',
    body: 'Exponential backoff from 2 s, capped at 60 s, randomised so a recovering receiver isn’t hit by every retry at once. Retry-After is honoured.',
  },
  {
    icon: RotateCcw,
    title: 'Dead letters and replay',
    body: 'After 8 attempts a delivery is kept as a dead letter, grouped by endpoint and error, and can be replayed one at a time or in bulk.',
  },
  {
    icon: Zap,
    title: 'Circuit breaker',
    body: 'Five failures in a row open an endpoint’s circuit. Deliveries wait without spending retries, then a single probe decides whether to resume.',
  },
  {
    icon: KeyRound,
    title: 'Signed requests',
    body: 'HMAC-SHA256 signatures following the Standard Webhooks spec, with secret rotation and a 24-hour overlap.',
  },
  {
    icon: ShieldCheck,
    title: 'SSRF protection',
    body: 'URLs pointing at private, loopback or cloud-metadata addresses are refused when created and again before every send.',
  },
  {
    icon: FileSearch,
    title: 'A record of every attempt',
    body: 'Status, latency, headers, the first 2 KB of the response and which worker sent it, kept for 30 days.',
  },
  {
    icon: FlaskConical,
    title: 'Chaos receiver',
    body: 'A demo receiver you can switch to 500s, timeouts, 429s or 410 at runtime. It verifies signatures and ignores duplicates.',
  },
];

const steps = [
  { n: '01', title: 'Ingest', body: 'The API validates the event, writes it with one pending delivery per subscribed endpoint, and answers 202 at once.' },
  { n: '02', title: 'Claim', body: 'Each worker slot takes the oldest due delivery with an atomic findOneAndUpdate and a lease. No two workers send the same one.' },
  { n: '03', title: 'Deliver', body: 'The worker checks the circuit, signs the request, re-checks the address, sends with a 10 s timeout and records the attempt.' },
  { n: '04', title: 'Recover', body: 'Failures are retried with backoff. A dead receiver trips the circuit. Whatever runs out of retries waits in the dead-letter queue.' },
];

const proofs = [
  'Many workers racing for one delivery: exactly one wins',
  'A worker crashes mid-send: the lease expires and another worker finishes the job',
  '500s retried with backoff, then dead-lettered after the last attempt',
  'A 429 with Retry-After waits as long as the receiver asked',
  'A probe that never reports back can’t leave a circuit stuck',
  'A private address is refused at send time, not just at creation',
];

const stack = ['MongoDB', 'Express', 'React 19', 'Node.js 22', 'TypeScript', 'Vitest + Supertest', 'TanStack Query', 'Tailwind CSS', 'Motion', 'Docker Compose'];

export function LandingPage() {
  const { user } = useAuth();
  const primary = user ? { to: '/', label: 'Open the dashboard' } : { to: '/login?mode=signup', label: 'Create an account' };

  return (
    <div className="min-h-dvh overflow-x-hidden">
      {/* Translucent bar: the page scrolls underneath it. */}
      <header className="material-bar sticky top-0 z-40 border-b border-line/60">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
          <Link to={user ? '/welcome' : '/'} aria-label="HookRelay home">
            <Logo />
          </Link>
          <nav aria-label="Sections" className="hidden items-center gap-6 text-[13px] text-muted md:flex">
            <a href="#simulator" className="hover:text-ink">Simulator</a>
            <a href="#built" className="hover:text-ink">What was built</a>
            <a href="#how" className="hover:text-ink">How it works</a>
            <a href="#tested" className="hover:text-ink">Testing</a>
          </nav>
          <div className="flex items-center gap-2">
            <a href={REPO} className="hidden rounded-lg px-2.5 py-1.5 text-[13px] text-muted hover:text-ink sm:inline-flex" target="_blank" rel="noreferrer">
              <GitBranch className="mr-1.5 size-4" />
              GitHub
            </a>
            {user ? (
              <CtaLink to="/" primary>
                Dashboard
              </CtaLink>
            ) : (
              <CtaLink to="/login">Sign in</CtaLink>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="relative">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 -top-40 h-[560px] bg-[radial-gradient(60%_50%_at_50%_30%,color-mix(in_srgb,var(--color-accent)_14%,transparent),transparent)]"
          />
          <div className="relative mx-auto max-w-6xl px-6 pt-20 pb-14 text-center sm:pt-28">
            <motion.p
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={settle}
              className="mx-auto inline-flex items-center gap-2 rounded-full border border-line-strong bg-surface/70 px-3 py-1 text-[12.5px] text-muted"
            >
              <span className="size-1.5 rounded-full bg-ok pulse-dot text-ok" />
              Webhook delivery, built on the MERN stack
            </motion.p>
            <motion.h1
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...settle, delay: 0.05 }}
              className="mx-auto mt-6 max-w-3xl text-balance text-[clamp(2.6rem,6.2vw,4.6rem)] leading-[1.02] font-semibold tracking-[-0.035em]"
            >
              Webhooks that arrive.
              <span className="block text-muted">Even when receivers don’t.</span>
            </motion.h1>
            <motion.p
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...settle, delay: 0.1 }}
              className="mx-auto mt-6 max-w-2xl text-[16px] leading-relaxed text-muted"
            >
              Send an event once. HookRelay signs it, delivers it to every subscribed endpoint, retries what fails, parks what
              keeps failing, and records every attempt so you can see exactly what happened and replay it.
            </motion.p>
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...settle, delay: 0.15 }}
              className="mt-9 flex flex-wrap items-center justify-center gap-3"
            >
              <a
                href="#simulator"
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-accent px-5 font-medium text-bg transition-[transform,filter] duration-100 ease-out hover:brightness-110 active:scale-[0.97]"
              >
                Try the simulator
                <ArrowRight className="size-4" />
              </a>
              <CtaLink to={primary.to} large>
                {primary.label}
              </CtaLink>
            </motion.div>

            <motion.dl
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ ...settle, delay: 0.25 }}
              className="mx-auto mt-16 grid max-w-3xl grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-4"
            >
              <Stat value="8" label="attempts, with backoff" />
              <Stat value="5" label="failures open the circuit" />
              <Stat value="30 d" label="of attempt history" />
              <Stat value="1" label="worker wins every claim" />
            </motion.dl>
          </div>
        </section>

        {/* Simulator */}
        <section id="simulator" className="scroll-mt-20 px-6 py-20">
          <div className="mx-auto max-w-6xl">
            <SectionHead
              eyebrow="Interactive"
              title="Break the receiver. Watch nothing get lost."
              body="Switch the receiver to 500s or timeouts and watch retries back off, the circuit open, and failed deliveries land in the dead-letter queue. Then fix it and replay them."
            />
            <Reveal className="mt-10">
              <DeliverySimulator />
            </Reveal>
          </div>
        </section>

        {/* What was built */}
        <section id="built" className="scroll-mt-20 border-t border-line/70 px-6 py-20">
          <div className="mx-auto max-w-6xl">
            <SectionHead
              eyebrow="What was built"
              title="The hard parts of delivery, handled."
              body="A REST API, a worker pool, a demo receiver and a live dashboard, all in TypeScript, with MongoDB as both the record and the work queue."
            />
            <div className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {features.map((f, i) => (
                <Reveal key={f.title} delay={(i % 3) * 0.05}>
                  <article className="h-full rounded-2xl border border-line bg-surface p-5 transition-colors duration-200 hover:border-line-strong">
                    <div className="grid size-9 place-items-center rounded-xl bg-accent/10 text-accent">
                      <f.icon className="size-[18px]" />
                    </div>
                    <h3 className="mt-4 font-semibold tracking-[-0.01em]">{f.title}</h3>
                    <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">{f.body}</p>
                  </article>
                </Reveal>
              ))}
            </div>

            <Reveal className="mt-3">
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-5">
                <div>
                  <h3 className="font-semibold tracking-[-0.01em]">And a dashboard to watch it all</h3>
                  <p className="mt-1 text-[13.5px] text-muted">
                    Overview with live charts, endpoints and their circuits, an event explorer, a timeline for every delivery,
                    dead letters, chaos controls and API keys.
                  </p>
                </div>
                <CtaLink to={primary.to}>{user ? 'Open the dashboard' : 'Try it'}</CtaLink>
              </div>
            </Reveal>
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="scroll-mt-20 border-t border-line/70 px-6 py-20">
          <div className="mx-auto max-w-6xl">
            <SectionHead
              eyebrow="How it works"
              title="The API never waits on a receiver."
              body="It writes to MongoDB and returns 202. Workers do every slow, failure-prone network call, so a dead receiver never slows ingest down."
            />
            <ol className="mt-12 grid gap-3 md:grid-cols-4">
              {steps.map((s, i) => (
                <Reveal key={s.n} delay={i * 0.06}>
                  <li className="relative h-full rounded-2xl border border-line bg-surface p-5">
                    <span className="font-mono text-[12px] text-accent">{s.n}</span>
                    <h3 className="mt-3 text-[17px] font-semibold tracking-[-0.015em]">{s.title}</h3>
                    <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">{s.body}</p>
                    {i < steps.length - 1 && (
                      <ArrowRight aria-hidden className="absolute top-1/2 -right-[11px] z-10 hidden size-4 -translate-y-1/2 text-faint md:block" />
                    )}
                  </li>
                </Reveal>
              ))}
            </ol>
            <Reveal className="mt-6">
              <p className="flex items-start gap-2.5 rounded-xl border border-line bg-bg px-4 py-3 text-[13.5px] text-muted">
                <LockKeyhole className="mt-0.5 size-4 shrink-0 text-faint" />
                <span>
                  Delivery is <span className="text-ink">at least once</span>, not exactly once: a receiver can see the same event
                  twice after a timeout, so it should ignore repeats of a <span className="font-mono text-ink">webhook-id</span> it
                  has already processed. The Chaos receiver does exactly that.
                </span>
              </p>
            </Reveal>
          </div>
        </section>

        {/* Testing */}
        <section id="tested" className="scroll-mt-20 border-t border-line/70 px-6 py-20">
          <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-start">
            <SectionHead
              align="left"
              eyebrow="Testing"
              title="Tested where delivery actually breaks."
              body="Unit tests for the pure logic, and integration tests that run against a real MongoDB and real HTTP receivers, in CI on every push. Each fix was checked by breaking the code on purpose and watching a test fail."
            />
            <Reveal>
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {proofs.map((p) => (
                  <li key={p} className="flex items-start gap-3 px-5 py-3.5 text-[14px]">
                    <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-ok" />
                    {p}
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>
        </section>

        {/* Stack */}
        <section className="border-t border-line/70 px-6 py-16">
          <div className="mx-auto max-w-6xl text-center">
            <p className="text-[12.5px] font-medium tracking-[0.08em] text-faint uppercase">Built with</p>
            <ul className="mt-5 flex flex-wrap justify-center gap-2">
              {stack.map((t) => (
                <li key={t} className="rounded-full border border-line bg-surface px-3 py-1 text-[13px] text-muted">
                  {t}
                </li>
              ))}
            </ul>
            <p className="mx-auto mt-6 max-w-xl text-[13px] text-faint">
              Developed with AI assistance. Every Code0 session is recorded in the{' '}
              <a className="text-muted underline decoration-line-strong underline-offset-4 hover:text-ink" href={`${REPO}/blob/main/docs/code0-sessions.md`} target="_blank" rel="noreferrer">
                development journal
              </a>
              .
            </p>
          </div>
        </section>

        {/* Closing CTA */}
        <section className="px-6 pt-6 pb-24">
          <Reveal className="mx-auto max-w-6xl">
            <div className="relative overflow-hidden rounded-3xl border border-line-strong bg-surface px-8 py-14 text-center">
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(50%_80%_at_50%_0%,color-mix(in_srgb,var(--color-accent)_12%,transparent),transparent)]"
              />
              <h2 className="relative text-[clamp(1.75rem,3.6vw,2.5rem)] leading-tight font-semibold tracking-[-0.025em]">
                See it with real deliveries.
              </h2>
              <p className="relative mx-auto mt-3 max-w-lg text-muted">
                Create an endpoint, fire a burst from the Chaos receiver, and follow every attempt on its timeline.
              </p>
              <div className="relative mt-8 flex flex-wrap justify-center gap-3">
                <CtaLink to={primary.to} primary large>
                  {primary.label}
                </CtaLink>
                <a
                  href={REPO}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-line-strong bg-surface-2 px-5 text-ink transition-transform duration-100 ease-out active:scale-[0.97]"
                >
                  <GitBranch className="size-4" />
                  View the code
                </a>
              </div>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="border-t border-line/70 px-6 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 text-[12.5px] text-faint">
          <Logo className="text-[13px] text-muted" />
          <p>Reliable webhook delivery on MongoDB, Express, React and Node.js.</p>
        </div>
      </footer>
    </div>
  );
}

function SectionHead({
  eyebrow,
  title,
  body,
  align = 'center',
}: {
  eyebrow: string;
  title: string;
  body: string;
  align?: 'center' | 'left';
}) {
  return (
    <Reveal className={cx('max-w-2xl', align === 'center' && 'mx-auto text-center')}>
      <p className="text-[12.5px] font-medium text-accent">{eyebrow}</p>
      <h2 className="mt-2 text-[clamp(1.75rem,3.4vw,2.5rem)] leading-[1.1] font-semibold tracking-[-0.025em]">{title}</h2>
      <p className="mt-3 text-[15px] leading-relaxed text-muted">{body}</p>
    </Reveal>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="bg-surface px-4 py-4">
      <dt className="sr-only">{label}</dt>
      <dd>
        <span className="block text-[26px] font-semibold tracking-[-0.02em] tabular">{value}</span>
        <span className="text-[12.5px] text-muted">{label}</span>
      </dd>
    </div>
  );
}

function CtaLink({
  to,
  children,
  primary,
  large,
}: {
  to: string;
  children: ReactNode;
  primary?: boolean;
  large?: boolean;
}) {
  return (
    <Link
      to={to}
      className={cx(
        'inline-flex items-center gap-1.5 font-medium transition-[transform,filter,border-color] duration-100 ease-out active:scale-[0.97]',
        large ? 'h-11 rounded-xl px-5' : 'h-8 rounded-lg px-3 text-[13px]',
        primary ? 'bg-accent text-bg hover:brightness-110' : 'border border-line-strong bg-surface-2 text-ink hover:border-faint',
      )}
    >
      {children}
    </Link>
  );
}
