import React from 'react';
import { LabLeaseGuard } from '@c2pig/lab-shell';
import { AisPage } from './pages/AisPage.tsx';

export default function App(): React.ReactElement {
  return (
    <LabLeaseGuard labSlug="ai-secops" labTitle="AI SecOps Analyst Agent">
      <AisPage />
    </LabLeaseGuard>
  );
}
