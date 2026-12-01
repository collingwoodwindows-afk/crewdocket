// Lead pipeline stage metadata — the ONE source of truth shared by the
// board (routes/Leads.svelte) and the drill (lib/LeadDrill.svelte).
// Before this existed the two files carried independent STAGES constants
// whose contacted/quoted hues were literally swapped (board: contacted
// violet / quoted amber; drill: contacted amber / quoted violet) and whose
// booked label disagreed ('Won' vs 'Booked'). The board mapping wins:
//   contacted = violet, quoted = amber, booked reads "Won".
// `color` feeds the board's rails/dots; `tone` feeds the drill's data-tone
// pills, stage stepper, and DrillShell accent; `action` is the board card's
// advance verb.
export const STAGE_META = [
  { k: 'new',       label: 'New',       color: '#7CC4F2', tone: 'indigo', action: 'Mark contacted' },
  { k: 'contacted', label: 'Contacted', color: '#a78bfa', tone: 'violet', action: 'Mark quoted' },
  { k: 'quoted',    label: 'Quoted',    color: '#fbbf24', tone: 'amber',  action: 'Mark won' },
  { k: 'booked',    label: 'Won',       color: '#34d399', tone: 'green',  action: 'Reopen' },
  { k: 'lost',      label: 'Lost',      color: '#f87171', tone: 'red',    action: 'Reopen' }
];
