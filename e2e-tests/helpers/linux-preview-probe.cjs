// Exercise the same packaged preview script the proxy injects. Keep the
// fixture offline and isolate user data before starting Chromium.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const [resources, root] = process.argv.slice(-2);
app.setPath("userData", root);
app.setPath("sessionData", root);
let window;
app
  .whenReady()
  .then(async () => {
    const fixture = path.join(root, "Prévia local");
    fs.mkdirSync(fixture);
    fs.copyFileSync(
      path.join(resources, "app.asar", "worker", "dyad-shim.js"),
      path.join(fixture, "shim.js"),
    );
    fs.writeFileSync(
      path.join(fixture, "app.html"),
      '<!doctype html><script src="shim.js"></script><button onclick="history.pushState({}, &quot;&quot;, &quot;#next&quot;)">Next</button>',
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
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await window.loadFile(path.join(fixture, "index.html"));
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
