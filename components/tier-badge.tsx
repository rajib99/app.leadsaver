import { Badge } from "@/components/ui/card";

const TIER_STYLE: Record<string, string> = {
  hot: "border-red-500 text-red-700 dark:text-red-300", warm: "border-amber-500 text-amber-700 dark:text-amber-300", cold: "border-sky-500 text-sky-700 dark:text-sky-300",
};

export function TierBadge({ tier, score }: { tier: string; score: number }) {
  return <Badge className={TIER_STYLE[tier]}>{tier} · {score}</Badge>;
}
