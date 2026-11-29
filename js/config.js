// Default constants. Edit by hand when they change; users can override them
// for their own browser in the Settings panel.
export const CONFIG = {
  escalationRate: 0.05,        // per fiscal year beyond the loaded GSA data
  firstLastDayFactor: 0.75,    // share of M&IE on the first and last day
  defaults: {
    airfare: 400,              // $ per traveler
    groundTransport: 50,       // $ per traveler
    conferenceFee: 0,          // $ per traveler, shown blank
    travelers: 1,
  },
  // Ask before closing the tab while trips exist that were edited after the
  // last export. Set to false to turn the prompt off.
  warnOnUnexportedRows: true,
};
