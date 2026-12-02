// 无头浏览器的共用部分：起一个不带任何扩展的 Chrome 或 Edge 实例、用调试协议和页面说话。
// 导出 PDF 和图片（export-print.ts）以及平面设计的测试（test-graphic.ts 等）用它。
// 找浏览器、启动和停掉浏览器、删临时配置目录都和别的无头测试一样交给 headless-browser.ts，这里只管调试协议。
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { launchHeadlessBrowser } from "./headless-browser.ts";

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private listeners = new Map<string, Array<(params: unknown) => void>>();
  private socket: WebSocket;

  /** 连接断了的原因；断了以后发命令直接失败 */
  private broken: Error | null = null;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    // 浏览器崩了、被关掉或连接出错时，还在等回复的命令一律失败，不然调用方会一直等下去
    // （连接已经关掉时 WebSocket.send 不报错，发出去的命令就这么没了）
    socket.addEventListener("close", () => this.fail(new Error("和无头浏览器的调试连接断了")));
    socket.addEventListener("error", () => this.fail(new Error("和无头浏览器的调试连接出错了")));
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } };
      if (message.id === undefined) {
        for (const listener of this.listeners.get(message.method ?? "") ?? []) listener(message.params);
        return;
      }
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result);
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)));
      socket.addEventListener("error", () => reject(new Error("连接浏览器调试端口失败")));
    });
  }

  on(method: string, listener: (params: unknown) => void): void {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
  }

  /** 连接是不是已经断了（浏览器崩了、被关掉，或者调用过 close()） */
  get closed(): boolean {
    return this.broken !== null || this.socket.readyState === WebSocket.CLOSING || this.socket.readyState === WebSocket.CLOSED;
  }

  /** 让还在等回复的命令都失败，以后的命令也直接失败。 */
  private fail(error: Error): void {
    this.broken ??= error;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const entry of waiting) entry.reject(this.broken);
  }

  /**
   * 发一条调试命令。timeoutMs 给了时，过了这么久还没回复就失败（页面脚本卡在死循环里时 Runtime.evaluate 永远不回）。
   * 连接已经断了时直接失败。
   */
  send<T>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (this.broken) return Promise.reject(this.broken);
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("和无头浏览器的调试连接已经关了"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        if (timer !== undefined) clearTimeout(timer);
      };
      this.pending.set(id, {
        resolve: (value) => {
          done();
          resolve(value as T);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new Error(`无头浏览器 ${Math.round(timeoutMs / 100) / 10} 秒内没有回复 ${method}`));
        }, Math.max(0, timeoutMs));
      }
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        done();
        reject(e as Error);
      }
    });
  }

  async evaluate<T>(expression: string, timeoutMs?: number): Promise<T> {
    const result = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  /** 断开连接；还在等回复的命令都失败。 */
  close(): void {
    this.fail(new Error("和无头浏览器的调试连接已经关了"));
    this.socket.close();
  }
}

export interface HeadlessPage {
  cdp: Cdp;
  /** 关掉浏览器，删掉它的临时用户目录 */
  close(): Promise<void>;
}

/**
 * 起一个无头浏览器并打开 url。不加载任何扩展（本机的浏览器装了扩展时，新的用户目录也会被塞进扩展的界面）。
 * 用完要调用 close()，关掉浏览器、删掉临时配置目录；本进程中途退出时 headless-browser.ts 也会兜底清理。
 */
export async function openHeadless(url: string, options: { width?: number; height?: number } = {}): Promise<HeadlessPage> {
  const cdpPort = await freePort();
  const browser = launchHeadlessBrowser(url, [
    "--disable-extensions",
    "--hide-scrollbars",
    `--window-size=${options.width ?? 1600},${options.height ?? 1000}`,
    `--remote-debugging-port=${cdpPort}`,
  ]);
  const close = () => browser.close();
  try {
    let pageUrl = "";
    const deadline = Date.now() + 30000;
    while (!pageUrl && Date.now() < deadline) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        pageUrl = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? "";
      } catch {
        // 浏览器还没起来
      }
      if (!pageUrl) await new Promise((resolve) => setTimeout(resolve, 80));
    }
    if (!pageUrl) throw new Error("30 秒内没有连上无头浏览器");
    const cdp = await Cdp.connect(pageUrl);
    return {
      cdp,
      close: async () => {
        cdp.close();
        await close();
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** 把一个文件夹当静态网站开在本机的一个空闲端口上。只听 127.0.0.1。 */
export async function serveFolder(root: string): Promise<{ url: string; close(): Promise<void> }> {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (rel.endsWith("/")) rel += "index.html";
    const full = path.resolve(base, `.${rel}`);
    if (!full.startsWith(base + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(full).pipe(res);
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
