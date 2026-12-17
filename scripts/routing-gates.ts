import type { Route, SourceRoute } from "@/lib/agent/route";

export type RoutingLabel = SourceRoute;

type ReviewedTurn = {
  label: RoutingLabel;
  firstSource: SourceRoute;
  turnSource: SourceRoute;
  finished: boolean;
  durationMs: number;
};

export function rightSource(label: RoutingLabel, route: Route) {
  return label === route || label === "both" && (route === "docs" || route === "web");
}

export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function routingGates(baseline: ReviewedTurn[], routed: ReviewedTurn[]) {
  const baselineMedian = median(baseline.filter(turn => turn.finished).map(turn => turn.durationMs));
  const routedMedian = median(routed.filter(turn => turn.finished).map(turn => turn.durationMs));
  const withoutLookup = routed.filter(turn => turn.label === "none");
  const documentQuestions = routed.filter(turn => turn.label === "docs" || turn.label === "both");
  const score = (hits: number, total: number, passes: (rate: number) => boolean) =>
    total ? `${passes(hits / total) ? "pass" : "fail"} (${hits}/${total})` : "pending";
  return {
    "At least 30 labeled observation turns": baseline.length >= 30 ? "pass" : "pending",
    "At least 90% reach a right source first": score(
      routed.filter(turn => rightSource(turn.label, turn.firstSource)).length, routed.length, rate => rate >= 0.9),
    "At most 5% needless lookups": score(
      withoutLookup.filter(turn => turn.turnSource !== "none").length, withoutLookup.length, rate => rate <= 0.05),
    "Fewer than 10% missed document lookups": score(
      documentQuestions.filter(turn => turn.turnSource !== "docs" && turn.turnSource !== "both").length,
      documentQuestions.length, rate => rate < 0.1),
    "Median finished-answer time does not increase": baselineMedian === null || routedMedian === null
      ? "pending" : routedMedian <= baselineMedian ? "pass" : "fail",
  };
}
