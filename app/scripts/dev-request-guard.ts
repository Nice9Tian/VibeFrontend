// 开发服务器（vite.config.ts）的写接口用的来源检查：哪些请求可以写盘。
// 写文件（/__fs/write、/__fs/remove）、改项目清单和新建项目（/__workspace/*）、导出（/__export/graphic）都会写盘，
// 后两样还能写到本机任意位置，所以只接受编辑器页面自己和本机的程序发来的请求。
import type { IncomingMessage } from "node:http";

/**
 * 请求是不是别的网站的页面发来的。浏览器会带上 Sec-Fetch-Site 和 Origin；命令行和测试脚本直接发的请求两样都没有，不算跨站
 * （是不是本机发的由 writeRefusal 另外看）。
 */
export function isCrossSite(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

/** 回环地址：127.0.0.0/8、::1，以及 IPv4 映射到 IPv6 的写法 ::ffff:127.x.x.x。 */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const v4 = address.toLowerCase().startsWith("::ffff:") ? address.slice(7) : address;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4)) return true;
  return address === "::1" || address.toLowerCase() === "0:0:0:0:0:0:0:1";
}

/**
 * 一个会写盘的请求要不要拒绝：拒绝时返回说明，接受时返回 null。
 * - 别的网站的页面发来的（Sec-Fetch-Site 或 Origin 对不上）：拒绝。
 * - 不带 Origin 的（命令行、测试脚本这类不是浏览器的程序）：只接受本机发来的。开发服务器默认只听本机，这条不影响平常用；
 *   设了 TAURI_DEV_HOST 或加了 --host 对外监听时，局域网里别的机器不带 Origin 直接发来的写请求不接受。
 * 浏览器里的页面发 POST 一定带 Origin，编辑器自己发的和页面同源，所以从别的机器打开编辑器时照常能存、能导出、能建项目。
 * 这只挡得住不带 Origin 的请求：对外监听时，别的机器上的程序自己填一个 Origin 并不难，不想让局域网写本机就别对外开。
 */
export function writeRefusal(req: IncomingMessage): string | null {
  if (isCrossSite(req)) return "不接受别的网站发来的写请求";
  if (!req.headers.origin && !isLoopbackAddress(req.socket?.remoteAddress)) return "不接受别的机器直接发来的写请求（只接受编辑器页面和本机的程序）";
  return null;
}
