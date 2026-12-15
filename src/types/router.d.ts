import "@tanstack/react-router";
declare module "@tanstack/react-router" {
  interface HistoryState {
    cullSettingsReturn?: boolean;
    inspirationFromAbout?: boolean;
    libraryReturnIndex?: number;
  }
}
