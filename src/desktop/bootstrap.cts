import { app } from "electron";

// Relaunching an app hidden in the tray must restore it, not start a second daemon.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void import("./main.js").catch((error) => {
    console.error(error);
    app.exit(1);
  });
}
