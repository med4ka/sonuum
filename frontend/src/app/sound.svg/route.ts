import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-static";

/** Frame the original transparent artwork at tab size during static export. */
export async function GET() {
  const image = await readFile(join(process.cwd(), "src/app/sound.svg/sound.png"));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="168 168 400 400">
    <style>@media (prefers-color-scheme: dark) { image { filter: invert(1) } }</style>
    <image width="736" height="736" href="data:image/png;base64,${image.toString("base64")}"/>
  </svg>`;
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
}
