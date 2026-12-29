import { Navigate, Route, Routes } from 'react-router-dom';
import { RequireAuth } from './auth/RequireAuth';
import { Layout } from './components/Layout';
import { ApplicationsPage } from './pages/ApplicationsPage';
import { GeneratePage } from './pages/GeneratePage';
import { JobLinksPage } from './pages/JobLinksPage';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProfilesPage } from './pages/ProfilesPage';
import { QuestionsPage } from './pages/QuestionsPage';
import { RunsPage } from './pages/RunsPage';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route index element={<OverviewPage />} />
          <Route path="jobs" element={<JobLinksPage />} />
          <Route path="applications" element={<ApplicationsPage />} />
          <Route path="generate" element={<GeneratePage />} />
          <Route path="runs" element={<RunsPage />} />
          <Route path="profiles" element={<ProfilesPage />} />
          <Route path="questions" element={<QuestionsPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
