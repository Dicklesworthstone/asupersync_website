// Runs before the static assets: one canonical host, the old site's addresses sent to their new places, the
// right type for the engine, and long caching for the files whose names carry their content hash.

const REPO = "https://github.com/Dicklesworthstone/asupersync";

// The old site's spec explorer mirrored these documents; each one now opens where it lives upstream. The
// formal semantics are at the root of the repository; everything else is under docs/.
const DOCS = {
  onramp: "onramp.md",
  integration: "integration.md",
  "macro-dsl": "macro-dsl.md",
  wasm: "WASM.md",
  "formal-semantics": "asupersync_v4_formal_semantics.md",
  "calm-analysis": "calm_analysis.md",
  "otp-comparison": "otp_comparison.md",
  "cancellation-testing": "cancellation-testing.md",
  benchmarking: "benchmarking.md",
  "replay-debugging": "replay-debugging.md",
  "security-threat-model": "security_threat_model.md",
  "threat-model": "THREAT_MODEL.md",
  "atp-architecture": "atp_architecture.md",
  "quic-atp-threat-model": "quic_atp_threat_model.md",
  "raptorq-baseline-bench": "raptorq_baseline_bench_profile.md",
  "raptorq-rollout-policy": "raptorq_controlled_rollout_policy.md",
  "raptorq-expected-loss": "raptorq_expected_loss_decision_contract.md",
  "raptorq-optimization": "raptorq_optimization_decision_records.md",
  "raptorq-closure-backlog": "raptorq_post_closure_opportunity_backlog.md",
  "raptorq-closure-signoff": "raptorq_program_closure_signoff_packet.md",
  "raptorq-rfc6330": "raptorq_rfc6330_clause_matrix.md",
  "raptorq-unit-tests": "raptorq_unit_test_matrix.md",
  "spork-deterministic-ordering": "spork_deterministic_ordering.md",
  "spork-glossary-invariants": "spork_glossary_invariants.md",
  "spork-operational-semantics": "spork_operational_semantics.md",
  "deadline-monitoring": "deadline-monitoring.md",
  "runtime-state-contention": "runtime_state_contention_inventory.md",
  "scheduler-arena-plan": "scheduler_arena_plan.md",
  "api-audit": "api_audit.md",
  "bead-harmonization": "bead-harmonization-migration.md",
};
const docUrl = (file) => `${REPO}/blob/main/${file === "asupersync_v4_formal_semantics.md" ? file : `docs/${file}`}`;

// Pages of the old site, by path. A redirect keeps the address's #fragment (browsers carry it over when the
// new address has none), and site.js maps the old fragments to the new page's sections.
const MOVED = {
  "/showcase": "/",
  "/architecture": "/",
  "/getting-started": "/start/",
  "/glossary": "/",
  "/opengraph-image": "/media/share/home-og.jpg",
  "/twitter-image": "/media/share/home-x.jpg",
  "/images/atp-og.jpg": "/media/share/atp-og.jpg",
  "/images/atp-twitter.jpg": "/media/share/atp-x.jpg",
  "/icon": "/icon.svg",
  "/favicon.ico": "/icon.svg",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.asupersync.com") {
      url.hostname = "asupersync.com";
      return Response.redirect(url.href, 308);
    }
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/spec-explorer") {
      // An own key only: `?doc=constructor` must not find Object.prototype's.
      const doc = url.searchParams.get("doc") ?? "";
      const file = Object.hasOwn(DOCS, doc) ? DOCS[doc] : undefined;
      return Response.redirect(file ? docUrl(file) : `${REPO}/tree/main/docs`, 301);
    }
    if (path.startsWith("/spec-docs/")) {
      const file = Object.values(DOCS).find((f) => f === path.slice("/spec-docs/".length));
      return Response.redirect(file ? docUrl(file) : `${REPO}/tree/main/docs`, 301);
    }
    if (MOVED[path]) return Response.redirect(new URL(MOVED[path], url.origin).href, 301);

    const response = await env.ASSETS.fetch(request);
    // Everything under /assets/ is named by its content hash, so a copy never goes stale. Only a 200 and a
    // 304 are marked: a 404 there (a deploy still landing, say) must not be kept by browsers for a year, and a
    // 304's headers replace the kept copy's, so one without the mark would turn the copy back to revalidating.
    if (url.pathname.startsWith("/assets/") && (response.status === 200 || response.status === 304)) {
      const kept = new Response(response.status === 304 ? null : response.body, response);
      kept.headers.set("Cache-Control", "public, max-age=31536000, immutable");
      // Streaming compilation needs application/wasm.
      if (url.pathname.endsWith(".wasm")) kept.headers.set("Content-Type", "application/wasm");
      return kept;
    }
    return response;
  },
};
