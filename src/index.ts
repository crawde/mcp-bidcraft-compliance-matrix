#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({
  name: "bidcraft-compliance-matrix-mcp",
  version: "0.1.0",
});

// ── Types ────────────────────────────────────────────────────────────

interface Requirement {
  id: string;
  section: string;
  text: string;
  type: "mandatory" | "desirable" | "informational";
  category: string;
  keywords: string[];
}

interface MatrixRow {
  requirementId: string;
  rfpSection: string;
  requirementText: string;
  type: "mandatory" | "desirable" | "informational";
  category: string;
  proposalSection: string;
  proposalVolume: string;
  status: "addressed" | "partial" | "gap" | "pending";
  notes: string;
}

interface ComplianceMatrix {
  title: string;
  rfpReference: string;
  totalRequirements: number;
  mandatory: number;
  desirable: number;
  informational: number;
  rows: MatrixRow[];
  summary: string;
}

// ── Requirement extraction engine ────────────────────────────────────

const MANDATORY_SIGNALS = [
  "shall",
  "must",
  "is required",
  "are required",
  "mandatory",
  "will provide",
  "is expected to",
  "contractor shall",
  "offeror shall",
  "vendor shall",
  "the contractor must",
  "shall comply",
  "shall submit",
  "shall demonstrate",
  "shall ensure",
  "shall maintain",
  "shall perform",
  "shall deliver",
  "required to",
  "failure to comply",
  "non-compliance",
];

const DESIRABLE_SIGNALS = [
  "should",
  "may",
  "is preferred",
  "is desirable",
  "is encouraged",
  "preferred",
  "optional",
  "ideally",
  "where possible",
  "when feasible",
  "it is recommended",
  "bonus",
  "plus",
  "advantage",
];

const CATEGORY_MAP: Record<string, string[]> = {
  technical: [
    "technical",
    "system",
    "architecture",
    "software",
    "hardware",
    "integration",
    "interface",
    "api",
    "database",
    "infrastructure",
    "cloud",
    "network",
    "platform",
    "solution",
    "technology",
    "development",
    "engineering",
  ],
  management: [
    "management",
    "project",
    "program",
    "schedule",
    "milestone",
    "plan",
    "risk",
    "quality",
    "oversight",
    "governance",
    "pmo",
    "agile",
    "scrum",
    "methodology",
  ],
  staffing: [
    "personnel",
    "staff",
    "team",
    "resource",
    "key personnel",
    "resume",
    "qualifications",
    "experience",
    "certification",
    "clearance",
    "labor category",
    "fte",
  ],
  past_performance: [
    "past performance",
    "experience",
    "reference",
    "similar work",
    "contract",
    "prior",
    "previous",
    "track record",
    "cpars",
    "ppirs",
  ],
  pricing: [
    "price",
    "cost",
    "pricing",
    "budget",
    "rate",
    "labor rate",
    "clin",
    "line item",
    "firm fixed",
    "time and materials",
    "t&m",
    "ceiling",
    "not to exceed",
  ],
  compliance: [
    "compliance",
    "regulatory",
    "security",
    "fedramp",
    "fisma",
    "nist",
    "hipaa",
    "itar",
    "dfars",
    "far",
    "508",
    "ada",
    "fips",
    "cmmc",
    "authorization",
    "ato",
  ],
  deliverables: [
    "deliverable",
    "report",
    "documentation",
    "artifact",
    "submission",
    "monthly report",
    "status report",
    "transition",
    "training",
    "knowledge transfer",
  ],
  administrative: [
    "administrative",
    "format",
    "page limit",
    "font",
    "submission",
    "deadline",
    "due date",
    "volume",
    "section",
    "tab",
    "attachment",
    "exhibit",
    "appendix",
  ],
};

const VOLUME_MAP: Record<string, string> = {
  technical: "Volume II — Technical Approach",
  management: "Volume II — Technical Approach",
  staffing: "Volume III — Staffing / Management",
  past_performance: "Volume IV — Past Performance",
  pricing: "Volume V — Price / Cost",
  compliance: "Volume II — Technical Approach",
  deliverables: "Volume II — Technical Approach",
  administrative: "Volume I — Administrative",
};

const SECTION_MAP: Record<string, string> = {
  technical: "Technical Approach & Methodology",
  management: "Project Management Plan",
  staffing: "Staffing Plan & Key Personnel",
  past_performance: "Past Performance References",
  pricing: "Price Proposal & Rate Tables",
  compliance: "Security & Compliance",
  deliverables: "Deliverables & Reporting",
  administrative: "Administrative & Format Compliance",
};

function classifyRequirementType(
  text: string
): "mandatory" | "desirable" | "informational" {
  const lower = text.toLowerCase();
  for (const signal of MANDATORY_SIGNALS) {
    if (lower.includes(signal)) return "mandatory";
  }
  for (const signal of DESIRABLE_SIGNALS) {
    if (lower.includes(signal)) return "desirable";
  }
  return "informational";
}

function classifyCategory(text: string): string {
  const lower = text.toLowerCase();
  let bestCategory = "technical";
  let bestScore = 0;

  for (const [category, keywords] of Object.entries(CATEGORY_MAP)) {
    let score = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCategory = category;
    }
  }

  return bestCategory;
}

function extractKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  const allKeywords = Object.values(CATEGORY_MAP).flat();
  return allKeywords.filter((kw) => lower.includes(kw)).slice(0, 5);
}

function extractRequirements(rfpText: string): Requirement[] {
  const requirements: Requirement[] = [];

  // Split on common section patterns
  const sectionPattern =
    /(?:^|\n)(?:(?:\d+(?:\.\d+)*\.?\s)|(?:[A-Z](?:\.\d+)*\.?\s)|(?:Section\s+\d+)|(?:[IVXLC]+\.\s))/gm;
  const sentences = rfpText
    .split(/(?<=[.;])\s+|\n{2,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20 && s.length < 2000);

  // Also try splitting on numbered items
  const numberedItems = rfpText
    .split(/\n(?=\s*(?:\d+[\.\)]\s|[a-z][\.\)]\s|[-*]\s))/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20 && s.length < 2000);

  const allChunks = [...new Set([...sentences, ...numberedItems])];
  let counter = 1;

  // Detect section headers
  const sectionHeaders: { start: number; name: string }[] = [];
  const headerPattern =
    /(?:^|\n)\s*(?:(\d+(?:\.\d+)*\.?)\s+)?([A-Z][A-Z\s&\/\-]{3,})\s*(?:\n|$)/gm;
  let hMatch;
  while ((hMatch = headerPattern.exec(rfpText)) !== null) {
    sectionHeaders.push({
      start: hMatch.index,
      name: (hMatch[1] ? hMatch[1] + " " : "") + hMatch[2].trim(),
    });
  }

  function findSection(text: string): string {
    const idx = rfpText.indexOf(text);
    if (idx === -1) return "General";
    let currentSection = "General";
    for (const sh of sectionHeaders) {
      if (sh.start <= idx) currentSection = sh.name;
      else break;
    }
    return currentSection;
  }

  for (const chunk of allChunks) {
    const type = classifyRequirementType(chunk);
    // Only include chunks that have requirement-like language
    if (type === "informational") {
      const hasAction =
        /\b(provide|submit|deliver|include|describe|demonstrate|ensure|maintain|support|implement|develop|perform|comply|document|report|conduct)\b/i.test(
          chunk
        );
      if (!hasAction) continue;
    }

    const category = classifyCategory(chunk);
    const section = findSection(chunk);
    const keywords = extractKeywords(chunk);

    requirements.push({
      id: `REQ-${String(counter++).padStart(3, "0")}`,
      section,
      text:
        chunk.length > 300
          ? chunk.substring(0, 297) + "..."
          : chunk,
      type,
      category,
      keywords,
    });
  }

  return requirements;
}

function buildMatrix(requirements: Requirement[]): ComplianceMatrix {
  const rows: MatrixRow[] = requirements.map((req) => ({
    requirementId: req.id,
    rfpSection: req.section,
    requirementText: req.text,
    type: req.type,
    category: req.category,
    proposalSection: SECTION_MAP[req.category] || "Technical Approach & Methodology",
    proposalVolume: VOLUME_MAP[req.category] || "Volume II — Technical Approach",
    status: "pending",
    notes: "",
  }));

  const mandatory = requirements.filter((r) => r.type === "mandatory").length;
  const desirable = requirements.filter((r) => r.type === "desirable").length;
  const informational = requirements.filter(
    (r) => r.type === "informational"
  ).length;

  const categories = [...new Set(requirements.map((r) => r.category))];
  const categoryBreakdown = categories
    .map((c) => `${c}: ${requirements.filter((r) => r.category === c).length}`)
    .join(", ");

  return {
    title: "RFP Compliance Matrix",
    rfpReference: "Extracted from provided RFP text",
    totalRequirements: requirements.length,
    mandatory,
    desirable,
    informational,
    rows,
    summary: `Extracted ${requirements.length} requirements (${mandatory} mandatory, ${desirable} desirable, ${informational} informational). Categories: ${categoryBreakdown}. All mandatory requirements must be addressed for a compliant submission.`,
  };
}

// ── Tool 1: Build Compliance Matrix ──────────────────────────────────

server.tool(
  "build_compliance_matrix",
  "Extract and classify all requirements from an RFP into a structured compliance matrix. Each requirement is categorized (technical, management, staffing, past performance, pricing, compliance, deliverables, administrative), classified by type (mandatory/desirable/informational), and mapped to the appropriate proposal volume and section. Essential first step in any RFP response.",
  {
    rfpText: z
      .string()
      .describe(
        "The full RFP text or relevant sections containing requirements, SOW, evaluation criteria, and instructions."
      ),
    rfpTitle: z
      .string()
      .optional()
      .describe("The RFP title or solicitation number for reference."),
  },
  async ({ rfpText, rfpTitle }) => {
    const requirements = extractRequirements(rfpText);

    if (requirements.length === 0) {
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                error: "No requirements extracted",
                suggestion:
                  "Ensure the RFP text contains requirement language (shall, must, is required, etc.) or action verbs (provide, submit, deliver, etc.).",
              },
              null,
              2
            ),
          },
        ],
      };
    }

    const matrix = buildMatrix(requirements);
    if (rfpTitle) {
      matrix.title = `Compliance Matrix — ${rfpTitle}`;
      matrix.rfpReference = rfpTitle;
    }

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(matrix, null, 2),
        },
      ],
    };
  }
);

// ── Tool 2: Map Proposal Sections ────────────────────────────────────

server.tool(
  "map_proposal_sections",
  "Given RFP requirements text, generate a proposal volume and section structure with cross-references. Maps each requirement to the standard government proposal volume structure (Vol I: Administrative, Vol II: Technical, Vol III: Staffing, Vol IV: Past Performance, Vol V: Price). Returns the recommended outline with requirement counts per section.",
  {
    rfpText: z
      .string()
      .describe(
        "The RFP text to analyze for section mapping. Include SOW, instructions to offerors, and evaluation criteria."
      ),
    customVolumes: z
      .string()
      .optional()
      .describe(
        "If the RFP specifies custom volume names or structure, provide them here to override defaults."
      ),
  },
  async ({ rfpText, customVolumes }) => {
    const requirements = extractRequirements(rfpText);

    // Build volume structure
    const volumes: Record<
      string,
      { sections: Record<string, string[]>; count: number }
    > = {};

    for (const req of requirements) {
      const vol =
        VOLUME_MAP[req.category] || "Volume II — Technical Approach";
      const sec =
        SECTION_MAP[req.category] || "Technical Approach & Methodology";

      if (!volumes[vol]) volumes[vol] = { sections: {}, count: 0 };
      if (!volumes[vol].sections[sec]) volumes[vol].sections[sec] = [];
      volumes[vol].sections[sec].push(
        `[${req.id}] (${req.type}) ${req.text.substring(0, 120)}${req.text.length > 120 ? "..." : ""}`
      );
      volumes[vol].count++;
    }

    // Build outline
    const outline: Record<string, unknown> = {
      proposalStructure: "Standard Government Proposal Volumes",
      totalRequirementsMapped: requirements.length,
      volumes: Object.entries(volumes)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([volName, volData]) => ({
          volume: volName,
          requirementCount: volData.count,
          sections: Object.entries(volData.sections).map(
            ([secName, reqs]) => ({
              section: secName,
              requirementCount: reqs.length,
              requirements: reqs,
            })
          ),
        })),
    };

    if (customVolumes) {
      outline.note =
        "Custom volume structure was provided. Review the mapping against your specific RFP instructions.";
    }

    // Cross-reference summary
    const crossRef = requirements.map((r) => ({
      id: r.id,
      rfpSection: r.section,
      proposalVolume:
        VOLUME_MAP[r.category] || "Volume II — Technical Approach",
      proposalSection:
        SECTION_MAP[r.category] || "Technical Approach & Methodology",
      type: r.type,
    }));

    outline.crossReferenceTable = crossRef;

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(outline, null, 2),
        },
      ],
    };
  }
);

// ── Tool 3: Validate Matrix Coverage ─────────────────────────────────

server.tool(
  "validate_matrix_coverage",
  "Cross-check a proposal draft against extracted RFP requirements. Identifies which requirements are addressed, partially addressed, or missing (gaps). Returns a compliance percentage, risk-ranked gap list prioritizing mandatory items, and specific remediation suggestions. Use after drafting to ensure nothing is missed before submission.",
  {
    rfpText: z
      .string()
      .describe("The original RFP text containing all requirements."),
    proposalText: z
      .string()
      .describe("Your proposal draft text to validate against requirements."),
    strictMode: z
      .boolean()
      .optional()
      .describe(
        "If true, requires exact keyword matches. Default is fuzzy matching (recommended)."
      ),
  },
  async ({ rfpText, proposalText, strictMode }) => {
    const requirements = extractRequirements(rfpText);
    const proposalLower = proposalText.toLowerCase();
    const strict = strictMode ?? false;

    const results: Array<{
      id: string;
      requirement: string;
      type: string;
      category: string;
      status: string;
      matchedKeywords: string[];
      missingKeywords: string[];
      riskLevel: string;
      remediation: string;
    }> = [];

    for (const req of requirements) {
      const keywords = extractKeywords(req.text);
      // Also extract nouns/verbs from the requirement
      const reqWords = req.text
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 4)
        .slice(0, 10);
      const allChecks = [...new Set([...keywords, ...reqWords])];

      const matched = allChecks.filter((kw) => proposalLower.includes(kw));
      const missing = allChecks.filter((kw) => !proposalLower.includes(kw));

      const coverage = allChecks.length > 0 ? matched.length / allChecks.length : 0;

      let status: string;
      if (strict) {
        status = coverage >= 0.8 ? "addressed" : coverage >= 0.4 ? "partial" : "gap";
      } else {
        status = coverage >= 0.5 ? "addressed" : coverage >= 0.25 ? "partial" : "gap";
      }

      let riskLevel: string;
      if (req.type === "mandatory" && status === "gap") riskLevel = "CRITICAL";
      else if (req.type === "mandatory" && status === "partial")
        riskLevel = "HIGH";
      else if (req.type === "desirable" && status === "gap")
        riskLevel = "MEDIUM";
      else riskLevel = "LOW";

      let remediation = "";
      if (status === "gap") {
        remediation = `Add a dedicated section addressing: ${req.text.substring(0, 150)}. Map to ${SECTION_MAP[req.category] || "Technical Approach"}.`;
      } else if (status === "partial") {
        remediation = `Strengthen coverage by addressing: ${missing.slice(0, 3).join(", ")}. Currently missing key terms from the requirement.`;
      }

      results.push({
        id: req.id,
        requirement:
          req.text.length > 200
            ? req.text.substring(0, 197) + "..."
            : req.text,
        type: req.type,
        category: req.category,
        status,
        matchedKeywords: matched,
        missingKeywords: missing,
        riskLevel,
        remediation,
      });
    }

    // Sort by risk: CRITICAL > HIGH > MEDIUM > LOW
    const riskOrder: Record<string, number> = {
      CRITICAL: 0,
      HIGH: 1,
      MEDIUM: 2,
      LOW: 3,
    };
    results.sort(
      (a, b) => (riskOrder[a.riskLevel] ?? 4) - (riskOrder[b.riskLevel] ?? 4)
    );

    const addressed = results.filter((r) => r.status === "addressed").length;
    const partial = results.filter((r) => r.status === "partial").length;
    const gaps = results.filter((r) => r.status === "gap").length;
    const critical = results.filter(
      (r) => r.riskLevel === "CRITICAL"
    ).length;
    const compliancePercent =
      results.length > 0
        ? Math.round(
            ((addressed + partial * 0.5) / results.length) * 100
          )
        : 0;

    const output = {
      complianceScore: `${compliancePercent}%`,
      verdict:
        critical > 0
          ? `NON-COMPLIANT — ${critical} mandatory requirement(s) not addressed`
          : compliancePercent >= 80
            ? "COMPLIANT — submission ready for review"
            : compliancePercent >= 60
              ? "PARTIALLY COMPLIANT — significant gaps remain"
              : "NON-COMPLIANT — major gaps across requirements",
      summary: {
        totalRequirements: results.length,
        addressed,
        partial,
        gaps,
        criticalGaps: critical,
      },
      gaps: results.filter(
        (r) => r.status === "gap" || r.status === "partial"
      ),
      fullMatrix: results,
    };

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(output, null, 2),
        },
      ],
    };
  }
);

// ── Tool 4: Generate Response Outline ────────────────────────────────

server.tool(
  "generate_response_outline",
  "Generate a structured response outline for each requirement in the compliance matrix. For each requirement, produces key points to address, evidence to include, suggested page allocation, and cross-references to other related requirements. Use this to plan your proposal writing before drafting.",
  {
    rfpText: z
      .string()
      .describe("The RFP text containing requirements to outline responses for."),
    companyContext: z
      .string()
      .optional()
      .describe(
        "Your company capabilities, past performance, and team expertise for tailored outlines."
      ),
    pageLimit: z
      .number()
      .optional()
      .describe(
        "Total proposal page limit (if specified in RFP). Used to allocate pages across sections."
      ),
  },
  async ({ rfpText, companyContext, pageLimit }) => {
    const requirements = extractRequirements(rfpText);
    const hasContext = !!(companyContext && companyContext.length > 20);
    const totalPages = pageLimit || 0;

    // Group by category for page allocation
    const categoryGroups: Record<string, Requirement[]> = {};
    for (const req of requirements) {
      if (!categoryGroups[req.category])
        categoryGroups[req.category] = [];
      categoryGroups[req.category].push(req);
    }

    // Page allocation weights
    const pageWeights: Record<string, number> = {
      technical: 0.35,
      management: 0.15,
      staffing: 0.15,
      past_performance: 0.15,
      pricing: 0.05,
      compliance: 0.05,
      deliverables: 0.05,
      administrative: 0.05,
    };

    // Build response outlines
    const outlines = Object.entries(categoryGroups).map(
      ([category, reqs]) => {
        const mandatoryCount = reqs.filter(
          (r) => r.type === "mandatory"
        ).length;
        const allocatedPages = totalPages
          ? Math.max(
              1,
              Math.round(totalPages * (pageWeights[category] || 0.05))
            )
          : null;

        const requirementOutlines = reqs.map((req) => {
          const outline: Record<string, unknown> = {
            requirementId: req.id,
            requirement:
              req.text.length > 200
                ? req.text.substring(0, 197) + "..."
                : req.text,
            type: req.type,
            responseStrategy: getResponseStrategy(req, hasContext),
            keyPointsToAddress: getKeyPoints(req),
            evidenceNeeded: getEvidenceNeeded(req),
            crossReferences: findRelatedRequirements(req, requirements),
          };

          return outline;
        });

        return {
          category,
          proposalVolume:
            VOLUME_MAP[category] || "Volume II — Technical Approach",
          proposalSection:
            SECTION_MAP[category] || "Technical Approach & Methodology",
          totalRequirements: reqs.length,
          mandatoryRequirements: mandatoryCount,
          suggestedPages: allocatedPages
            ? `${allocatedPages} pages`
            : "Determine based on RFP page limits",
          requirements: requirementOutlines,
        };
      }
    );

    const result = {
      proposalTitle: "Response Outline",
      totalRequirements: requirements.length,
      categoriesIdentified: Object.keys(categoryGroups).length,
      pageLimit: totalPages || "Not specified",
      sections: outlines,
      writingGuidelines: [
        "Address every mandatory requirement with explicit 'shall' compliance language",
        "Use the RFP's exact terminology — mirror their words back",
        "Lead each section with your strongest differentiator",
        "Include quantified evidence: metrics, percentages, dollar values",
        "Cross-reference related sections to show integrated understanding",
        "End each section with a compliance statement confirming full adherence",
      ],
    };

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

function getResponseStrategy(
  req: Requirement,
  hasContext: boolean | undefined
): string {
  const strategies: Record<string, string> = {
    technical: hasContext
      ? "Map your specific technical capabilities to each requirement. Lead with your most relevant solution."
      : "Describe your technical approach with clear methodology. Reference industry standards.",
    management: hasContext
      ? "Show your proven management framework with real project examples."
      : "Present a structured management plan with clear governance, reporting, and escalation paths.",
    staffing:
      "Provide named key personnel with relevant qualifications. Include years of experience and certifications.",
    past_performance:
      "Cite 3-5 contracts of similar scope, size, and complexity. Include CPARS ratings if available.",
    pricing:
      "Present clear, auditable pricing aligned with the contract type. No ambiguity in CLINs or rates.",
    compliance:
      "Demonstrate current certifications and compliance posture. Reference specific standards (NIST, FISMA, etc.).",
    deliverables:
      "Define each deliverable with format, frequency, review cycle, and acceptance criteria.",
    administrative:
      "Follow all formatting instructions precisely. This is a pass/fail gate.",
  };
  return (
    strategies[req.category] ||
    "Address the requirement directly with evidence of capability."
  );
}

function getKeyPoints(req: Requirement): string[] {
  const points: string[] = [];
  const lower = req.text.toLowerCase();

  if (lower.includes("shall") || lower.includes("must")) {
    points.push(
      "State explicit compliance: 'We shall...' or 'Our approach fully complies with...'"
    );
  }
  if (
    lower.includes("experience") ||
    lower.includes("demonstrate") ||
    lower.includes("proven")
  ) {
    points.push("Provide specific examples with measurable outcomes");
  }
  if (
    lower.includes("plan") ||
    lower.includes("approach") ||
    lower.includes("methodology")
  ) {
    points.push(
      "Detail your step-by-step methodology with timeline and milestones"
    );
  }
  if (
    lower.includes("report") ||
    lower.includes("deliverable") ||
    lower.includes("documentation")
  ) {
    points.push(
      "Specify format, frequency, and review/approval process for each deliverable"
    );
  }
  if (
    lower.includes("security") ||
    lower.includes("compliance") ||
    lower.includes("certification")
  ) {
    points.push(
      "Reference specific certifications held and compliance frameworks followed"
    );
  }
  if (
    lower.includes("transition") ||
    lower.includes("phase-in") ||
    lower.includes("onboarding")
  ) {
    points.push(
      "Provide a phased transition plan with minimal disruption to operations"
    );
  }
  if (
    lower.includes("risk") ||
    lower.includes("mitigation") ||
    lower.includes("contingency")
  ) {
    points.push(
      "Identify top risks with likelihood/impact and specific mitigation strategies"
    );
  }

  if (points.length === 0) {
    points.push("Address the requirement directly with supporting evidence");
    points.push(
      "Use the evaluator's language — mirror terminology from the RFP"
    );
  }

  return points;
}

function getEvidenceNeeded(req: Requirement): string[] {
  const evidence: string[] = [];
  const cat = req.category;

  if (cat === "technical") {
    evidence.push("Architecture diagrams or solution overview");
    evidence.push("Similar implementations with outcomes");
  }
  if (cat === "past_performance") {
    evidence.push("Contract numbers, values, and performance periods");
    evidence.push("Client references with contact information");
    evidence.push("CPARS/PPIRS ratings if available");
  }
  if (cat === "staffing") {
    evidence.push("Resumes of key personnel");
    evidence.push("Certification documentation");
    evidence.push("Organizational chart");
  }
  if (cat === "management") {
    evidence.push("Work Breakdown Structure (WBS)");
    evidence.push("Project schedule with milestones");
    evidence.push("Quality assurance plan");
  }
  if (cat === "compliance") {
    evidence.push("Current certification documentation");
    evidence.push("Security assessment reports");
  }
  if (cat === "pricing") {
    evidence.push("Rate justification / basis of estimate");
    evidence.push("Labor category descriptions");
  }

  if (evidence.length === 0) {
    evidence.push("Supporting documentation relevant to the requirement");
  }

  return evidence;
}

function findRelatedRequirements(
  req: Requirement,
  allReqs: Requirement[]
): string[] {
  const related: string[] = [];
  const reqKeywords = new Set(req.keywords);

  for (const other of allReqs) {
    if (other.id === req.id) continue;
    const overlap = other.keywords.filter((kw) => reqKeywords.has(kw));
    if (overlap.length >= 2) {
      related.push(
        `${other.id} (${other.category}) — shared: ${overlap.join(", ")}`
      );
    }
    if (related.length >= 3) break;
  }

  return related;
}

// ── Tool 5: Info ─────────────────────────────────────────────────────

server.tool(
  "bidcraft_compliance_info",
  "Get information about BidCraft Compliance Matrix MCP capabilities and pricing.",
  {},
  async () => {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              name: "BidCraft Compliance Matrix",
              description:
                "Build structured compliance matrices from RFPs. Extract requirements, map to proposal sections, validate coverage, and plan responses.",
              website: "https://bidcraft.site",
              tools: [
                "build_compliance_matrix — Extract & classify all RFP requirements into a structured matrix",
                "map_proposal_sections — Map requirements to standard proposal volume structure",
                "validate_matrix_coverage — Cross-check proposal draft against RFP requirements",
                "generate_response_outline — Create structured response outlines for each requirement",
              ],
              pricing: {
                free_mcp: "3 matrix builds per day",
                per_proposal: "$29 — Full compliance matrix + DOCX export",
                pro: "$799/mo — Unlimited matrices, auto-validation, team sharing",
                team: "$1,499/mo — Pro for 5 users + shared workspace",
              },
              related_tools: [
                "mcp-bidcraft — RFP analysis & proposal generation",
                "bidcraft-win-strategy-mcp — Win scoring, pricing & capture planning",
              ],
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ── Start ────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
