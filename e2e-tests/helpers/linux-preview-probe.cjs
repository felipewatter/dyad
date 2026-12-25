// Exercise the same packaged preview script the proxy injects. Keep the
// fixture offline and isolate user data before starting Chromium.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const [resources, root, phase] = process.argv.slice(-3);
app.setPath("userData", root);
app.setPath("sessionData", root);
let window;
app
  .whenReady()
  .then(async () => {
    const fixture = path.join(root, "Prévia local");
    assert.equal(app.getPath("userData"), root);
    const database = new DatabaseSync(path.join(root, "fixture.sqlite"), {
      readOnly: phase === "reopen",
    });
    try {
      if (phase === "create") {
        database.exec(
          "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
        );
        database
          .prepare("INSERT INTO projects VALUES (1, ?)")
          .run(path.basename(fixture));
      } else {
        assert.equal(phase, "reopen");
        assert.equal(
          database.prepare("PRAGMA quick_check").get().quick_check,
          "ok",
        );
        assert.equal(
          database.prepare("SELECT name FROM projects WHERE id=1").get().name,
          path.basename(fixture),
        );
      }
    } finally {
      database.close();
    }
    if (phase === "create") {
      fs.mkdirSync(fixture, { mode: 0o700 });
      fs.copyFileSync(
        path.join(resources, "app.asar", "worker", "dyad-shim.js"),
        path.join(fixture, "shim.js"),
      );
      fs.writeFileSync(
        path.join(fixture, "app.html"),
        '<!doctype html><script src="shim.js"></script><p data-testid="content">Initial project</p><button onclick="history.pushState({}, &quot;&quot;, &quot;#next&quot;)">Next</button>',
      );
      fs.writeFileSync(
        path.join(fixture, "index.html"),
        `<!doctype html>
    <output id="state">waiting</output>
    <script>
      addEventListener("message", event=>{
        if(event.source!==document.querySelector("iframe")?.contentWindow)return;
        if(event.data?.type==="dyad-document-loaded")document.querySelector("output").textContent="ready";
        if(event.data?.type==="pushState"&&event.data.payload.newUrl.endsWith("#next"))document.querySelector("output").textContent="navigated";
      });
    </script>
    <iframe title="Preview" src="app.html"></iframe>`,
      );
    }
    assert.equal(fs.statSync(fixture).mode & 0o077, 0);
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    // This fixture has no reason to reach a network provider.
    window.webContents.session.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*"] },
      (_details, callback) => callback({ cancel: true }),
    );
    await window.loadFile(path.join(fixture, "index.html"));
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
