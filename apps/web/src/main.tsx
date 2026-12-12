import './index.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { AuthProvider, useAuth } from './lib/auth';
import { ApiKeysPage } from './pages/ApiKeys';
import { ChaosPage } from './pages/Chaos';
import { DlqPage } from './pages/Dlq';
import { EndpointDetailPage } from './pages/EndpointDetail';
import { EndpointsPage } from './pages/Endpoints';
import { EventDetailPage } from './pages/EventDetail';
import { EventsPage } from './pages/Events';
import { LandingPage } from './pages/Landing';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 1000, retry: 1, refetchOnWindowFocus: true },
  },
});

function App() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) {
    return (
      <Routes>
        <Route index element={<LandingPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }
  return (
    <Routes>
      {/* The landing page stays reachable when signed in, for showing the project before the dashboard. */}
      <Route path="welcome" element={<LandingPage />} />
      <Route path="login" element={<Navigate to="/" replace />} />
      <Route element={<Layout />}>
        <Route index element={<OverviewPage />} />
        <Route path="endpoints" element={<EndpointsPage />} />
        <Route path="endpoints/:id" element={<EndpointDetailPage />} />
        <Route path="events" element={<EventsPage />} />
        <Route path="events/:id" element={<EventDetailPage />} />
        <Route path="dlq" element={<DlqPage />} />
        <Route path="chaos" element={<ChaosPage />} />
        <Route path="api-keys" element={<ApiKeysPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Honour the OS "reduce motion" setting for every animation. */}
    <MotionConfig reducedMotion="user">
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </MotionConfig>
  </StrictMode>,
);
