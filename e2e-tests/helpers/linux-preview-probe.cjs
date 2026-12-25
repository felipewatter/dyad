// Exercise the same packaged preview script the proxy injects. Keep the
// fixture offline and isolate user data before starting Chromium.
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const { createRequire } = require("node:module");
const { drizzle } = require("drizzle-orm/better-sqlite3");
const { migrate } = require("drizzle-orm/better-sqlite3/migrator");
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
    const archive = path.join(resources, "app.asar");
    const packaged = createRequire(path.join(archive, "package.json"));
    assert.ok(
      packaged.resolve("better-sqlite3").startsWith(archive + path.sep),
    );
    const Database = packaged("better-sqlite3");
    const database = new Database(path.join(root, "sqlite.db"), {
      readonly: phase === "reopen",
      fileMustExist: phase === "reopen",
    });
    try {
      database.pragma("foreign_keys = ON");
      if (phase === "create") {
        migrate(drizzle(database), {
          migrationsFolder: path.join(archive, "drizzle"),
        });
        database.transaction(() => {
          database
            .prepare("INSERT INTO apps(id, name, path) VALUES(1, ?, ?)")
            .run("Local preview", fixture);
          database
            .prepare("INSERT INTO chats(id, app_id, title) VALUES(1, 1, ?)")
            .run("Preview check");
          database
            .prepare(
              "INSERT INTO messages(chat_id,role,content) VALUES(1,'user',?)",
            )
            .run("Saved fixture");
        })();
      } else {
        assert.equal(phase, "reopen");
      }
      assert.equal(database.pragma("quick_check", { simple: true }), "ok");
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      const row = database
        .prepare(
          "SELECT a.path, m.content FROM apps a JOIN chats c ON c.app_id=a.id JOIN messages m ON m.chat_id=c.id WHERE a.id=1",
        )
        .get();
      assert.equal(row.path, fixture);
      assert.equal(row.content, "Saved fixture");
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
    // Test a disposable local Git repository. Ignore developer identity, signing and hooks.
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        {
          cwd: fixture,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: root,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
          },
        },
      ).trim();
    if (phase === "create") {
      git("init", "-q", "-b", "main");
      git("add", "app.html");
      git("commit", "-qm", "Initial local preview");
      assert.equal(git("status", "--porcelain", "--", "app.html"), "");
    } else {
      assert.equal(
        git("status", "--porcelain", "--", "app.html"),
        "M app.html",
      );
      assert.match(
        fs.readFileSync(path.join(fixture, "app.html"), "utf8"),
        /Edited project/,
      );
    }
    assert.match(git("show", "HEAD:app.html"), /Initial project/);
    const vault = path.join(root, "fixture.secret");
    const backend = safeStorage.getSelectedStorageBackend();
    if (phase === "create") {
      if (
        !["basic_text", "unknown"].includes(backend) &&
        safeStorage.isEncryptionAvailable()
      ) {
        fs.writeFileSync(
          vault,
          safeStorage.encryptString("temporary fixture"),
          { mode: 0o600, flag: "wx" },
        );
      } else
        console.info(
          "OS keyring unavailable. Encrypted persistence was not exercised.",
        );
    } else if (fs.existsSync(vault)) {
      assert.equal(fs.statSync(vault).mode & 0o077, 0);
      assert.equal(
        safeStorage.decryptString(fs.readFileSync(vault)),
        "temporary fixture",
      );
    }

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
