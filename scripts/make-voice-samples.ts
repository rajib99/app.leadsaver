import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** Tone files stand in for speech: MockTranscriber maps each file's hash to the transcript below. */
const SAMPLES: [string, string, number][] = [
  ["01", "Hi, my name is Sam and we're looking to buy a three bedroom house in Riverside", 4.2],
  ["02", "We're already pre-approved for a mortgage, budget around seven hundred thousand", 3.6],
  ["03", "We'd like to move as soon as possible", 2.4],
  ["unclear", "", 0.8],
];
const manifest: Record<string, { text: string; seconds: number }> = {};
SAMPLES.forEach(([name, text, seconds], i) => {
  const file = `samples/voice/${name}.ogg`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${300 + i * 100}:duration=${seconds}`, "-c:a", "libopus", "-map_metadata", "-1", "-fflags", "+bitexact", file]);
  manifest[createHash("sha256").update(readFileSync(file)).digest("hex")] = { text, seconds };
});
writeFileSync("samples/voice/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
