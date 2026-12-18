import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test(
  "HTTP with real sndcli and isolated Linux library",
  { skip: process.platform !== "linux", timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "snd-api-"));
    const data = join(dir, "data", "soundcli"),
      music = join(dir, "Music", "soundcli");
    await mkdir(data, { recursive: true });
    await mkdir(music, { recursive: true });
    const tracks = {};
    for (const name of ["demo.mp3", "../outside.mp3"]) {
      const filePath = join(music, name),
        id = "local:" + name;
      await writeFile(filePath, "0123456789");
      tracks[id] = {
        id,
        source: "local",
        sourceTrackId: name,
        title: name,
        filePath,
        fileSize: 10,
        addedAt: new Date(),
      };
    }
    await writeFile(
      join(data, "library.json"),
      JSON.stringify({ version: 1, tracks }),
    );
    const key = "test-only-12345678901234567890";
    const child = spawn(process.execPath, ["server.js"], {
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        XDG_DATA_HOME: join(dir, "data"),
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_CACHE_HOME: join(dir, "cache"),
        PORT: "0",
        API_KEY: key,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    t.after(async () => {
      if (child.exitCode === null) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
      await rm(dir, { recursive: true, force: true });
    });
    const port = Number(
      String((await once(child.stdout, "data"))[0])
        .split(" ")
        .at(-1),
    );
    const base = "http://127.0.0.1:" + port;
    const get = (p, headers = {}, method = "GET") =>
      fetch(base + p, {
        method,
        headers: { authorization: "Bearer " + key, ...headers },
      });
    const post = (data) =>
      fetch(base + "/v1/add", {
        method: "POST",
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      });
    assert.equal((await fetch(base + "/health")).status, 200);
    assert.equal((await fetch(base + "/v1/library")).status, 401);
    assert.equal((await get("/v1/watch")).status, 200);
    for (const links of [
      [],
      ["--help"],
      ["https://soundcloud.com.evil.example/a"],
      ["http://localhost/"],
    ])
      assert.equal((await post({ links })).status, 400);
    const links = ["https://soundcloud.com/example"];
    assert.equal((await post({ links, into: "../abc" })).status, 400);
    const response = await post({ links });
    assert.equal(response.status, 202);
    let j;
    for (let i = 0; i < 1000; i++) {
      j = await (await get(response.headers.get("location"))).json();
      if (j.finished) break;
      await delay(100);
    }
    assert.equal(j.exit, 2, JSON.stringify(j));
    assert.equal(j.state, "failed");
    const rows = await (await get("/v1/library?q=demo")).json();
    assert.equal(rows.total, 1, JSON.stringify(rows));
    const url = rows.items[0].stream;
    assert.equal(
      (await get(url, {}, "HEAD")).headers.get("content-length"),
      "10",
    );
    const part = await get(url, { range: "bytes=2-5" });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), "2345");
    assert.equal(await (await get(url, { range: "bytes=-2" })).text(), "89");
    assert.equal((await get(url, { range: "bytes=12-" })).status, 416);
    assert.equal((await get("/v1/audio?id=local:../outside.mp3")).status, 404);
  },
);
