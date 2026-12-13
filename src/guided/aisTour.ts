import type { DriveStep } from 'driver.js';
import { AIS_MISSIONS } from './aisMissions.ts';
import type { LabMode } from './shell/guidedTypes.ts';
import { guidedPathSteps, modeSwitchStep, startLabTour, tourButtonStep } from './shell/labTour.ts';

export const TOUR_STORAGE_KEY = 'ai-secops.tour.seen';

const intro: DriveStep = {
  popover: {
    title: 'Lab orientation: AI SecOps Analyst Agent',
    description:
      'You play Sam (On-call SecOps) and Lee (Auditor). Chat with the AI SecOps specialist on the left, keep every claim grounded in citations, approve containment into Tines 3B, and verify the ledger chain.'
  }
};

function stepsFor(mode: LabMode): DriveStep[] {
  const n = AIS_MISSIONS.length;
  if (mode === 'guided') return [intro, modeSwitchStep(n), ...guidedPathSteps(n), tourButtonStep];
  return [
    intro,
    modeSwitchStep(n),
    { element: '#tour-missions', popover: { title: 'Missions', description: 'Compact mission cards. Click one to inspect its steps or jump straight to a control. Progress stays ticked once earned.' } },
    { element: '[data-focus="ais-replay-bar"]', popover: { title: 'Analyst Desk (Left Pane)', description: 'Replay synthetic attacks, chat with the AI SecOps specialist, approve Tines runs as Sam, or verify the chain as Lee.' } },
    { element: '.xray-drawer', popover: { title: 'X-Ray telemetry', description: 'Inspect the live W3C traceparent spans behind every request.' } },
    tourButtonStep
  ];
}

export function startAisTour(mode: LabMode): void {
  startLabTour(TOUR_STORAGE_KEY, stepsFor(mode));
}
