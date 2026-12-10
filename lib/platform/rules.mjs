// Draft financial rules from the implementation package (reference/ledger_district_rules.json).
// Status draft_not_executable: client-facing results stay preliminary until a professionally
// approved release (approved_by and effective_from set) replaces this file.
export const draftRules = Object.freeze({
 "version": "0.1.0-draft",
 "status": "draft_not_executable",
 "effective_from": null,
 "approved_by": null,
 "architecture": {
  "rules_first": true,
  "ai_optional": true,
  "ai_default": false,
  "unrecognized_operator": "reject",
  "missing_data": "unknown",
  "default_access": "none",
  "connected_default": "read_only"
 },
 "classification": {
  "naics_vintage": 2022,
  "catalog_status": "load_and_validate_official_six_digit_catalog_before_release",
  "routing_order": [
   "approved_exact_six_digit_mapping",
   "approved_business_model_override",
   "sector_candidate",
   "specialist_review"
  ],
  "exact_mappings": {},
  "sector_54": "split_by_confirmed_business_model",
  "specialist_review_sectors": [
   "52",
   "55",
   "61",
   "92"
  ],
  "archetypes": [
   {
    "id": "A1",
    "candidate_sector_prefixes": [
     "11",
     "31",
     "32",
     "33",
     "42",
     "44",
     "45"
    ],
    "micro_profiles": [
     "discrete_process_manufacturing",
     "ecommerce_omnichannel",
     "wholesale_distribution"
    ],
    "stress_check_keys": [
     "inventory_count",
     "negative_inventory",
     "landed_cost",
     "cogs_cutoff",
     "merchant_clearing",
     "returns_reserve"
    ]
   },
   {
    "id": "A2",
    "candidate_sector_prefixes": [
     "21",
     "23"
    ],
    "micro_profiles": [
     "general_specialty_contractors",
     "architecture_engineering",
     "custom_fabrication"
    ],
    "stress_check_keys": [
     "job_costing",
     "wip_schedule",
     "retainage",
     "milestone_billing",
     "over_time_criteria",
     "cutoff"
    ]
   },
   {
    "id": "A3",
    "candidate_sector_prefixes": [
     "51"
    ],
    "micro_profiles": [
     "b2b_enterprise_saas",
     "usage_based_apps",
     "digital_media_licensing"
    ],
    "stress_check_keys": [
     "contract_register",
     "deferred_revenue",
     "performance_obligations",
     "usage_metering",
     "commission_amortization",
     "software_costs"
    ]
   },
   {
    "id": "A4",
    "candidate_sector_prefixes": [
     "56",
     "81"
    ],
    "micro_profiles": [
     "legal_fiduciary",
     "consulting_agency",
     "staffing_recruiting"
    ],
    "stress_check_keys": [
     "time_capture",
     "unbilled_receivables",
     "retainer_liability",
     "pass_through_expenses",
     "vendor_w9",
     "payroll_float"
    ]
   },
   {
    "id": "A5",
    "candidate_sector_prefixes": [
     "62"
    ],
    "micro_profiles": [
     "insurance_billed",
     "cash_pay_concierge_medspa",
     "behavioral_home_care"
    ],
    "stress_check_keys": [
     "remittance_matching",
     "allowance_reserve",
     "denial_review",
     "prepaid_packages",
     "phi_isolation",
     "billing_cutoff"
    ]
   },
   {
    "id": "A6",
    "candidate_sector_prefixes": [
     "22",
     "48",
     "49",
     "53",
     "71",
     "72"
    ],
    "micro_profiles": [
     "restaurants_hospitality",
     "real_estate_operators",
     "logistics_fleet_rental"
    ],
    "stress_check_keys": [
     "pos_settlement",
     "tip_reporting",
     "rent_roll",
     "escrow",
     "asset_register",
     "lease_schedule"
    ]
   }
  ]
 },
 "complexity_tiers": [
  {
   "id": "T1",
   "annual_revenue_usd": {
    "min_inclusive": 0,
    "max_exclusive": 5000000
   },
   "weight_multiplier": 1,
   "controls": [
    "bank_feeds",
    "vendor_compliance",
    "tax_ready_records"
   ]
  },
  {
   "id": "T2",
   "annual_revenue_usd": {
    "min_inclusive": 5000000,
    "max_inclusive": 32000000
   },
   "weight_multiplier": 1.25,
   "controls": [
    "sod",
    "departmental_reporting",
    "cutoffs",
    "covenant_reporting_if_applicable"
   ]
  },
  {
   "id": "T3",
   "annual_revenue_usd": {
    "min_exclusive": 32000000
   },
   "weight_multiplier": 1.5,
   "controls": [
    "technical_memos",
    "strict_close",
    "tax_method_review"
   ]
  }
 ],
 "tax_parameters": {
  "irc448c": {
   "2026": 32000000,
   "2027": 33000000,
   "basis": "prior_three_tax_year_average_gross_receipts",
   "requires_review": [
    "aggregation",
    "short_years",
    "tax_shelter",
    "entity_type",
    "statutory_exceptions"
   ],
   "source": [
    "https://www.irs.gov/irb/2025-45_IRB",
    "https://www.irs.gov/irb/2026-48_irb"
   ],
   "unknown_tax_year": "block_affected_rule",
   "automatic_method_change": false
  }
 },
 "flags": [
  {
   "id": "multi_state_fx",
   "question": "Do you have employees, offices, or customers in more than one state or country?",
   "declared_values": [
    "yes",
    "no",
    "unsure"
   ],
   "detector_keys": [
    "payroll_jurisdictions",
    "sales_tax_accounts",
    "foreign_currency_entries"
   ],
   "candidate_controls": [
    "nexus_review",
    "asc830_review"
   ],
   "detection_stage": "after_authorized_initial_sync",
   "confirmation": "professional_review",
   "missing_evidence": "unknown"
  },
  {
   "id": "custodial_trust",
   "question": "Do you hold retainers, deposits or escrow money belonging to someone else?",
   "declared_values": [
    "yes",
    "no",
    "unsure"
   ],
   "detector_keys": [
    "trust_iolta_escrow_retainer_accounts"
   ],
   "candidate_controls": [
    "restricted_funds_review",
    "liability_classification"
   ],
   "detection_stage": "after_authorized_initial_sync",
   "confirmation": "professional_review",
   "missing_evidence": "unknown"
  },
  {
   "id": "payment_processors",
   "question": "Do you collect payments via Stripe, Square, Toast, Shopify or Amazon?",
   "declared_values": [
    "yes",
    "no",
    "unsure"
   ],
   "detector_keys": [
    "merchant_payout_descriptions",
    "clearing_accounts"
   ],
   "candidate_controls": [
    "gross_to_net_reconciliation"
   ],
   "detection_stage": "after_authorized_initial_sync",
   "confirmation": "professional_review",
   "missing_evidence": "unknown"
  },
  {
   "id": "fixed_assets_leases",
   "question": "Do you own major equipment or vehicles, or rent commercial premises?",
   "declared_values": [
    "yes",
    "no",
    "unsure"
   ],
   "detector_keys": [
    "fixed_assets_screening_over_10000_usd",
    "recurring_rent"
   ],
   "candidate_controls": [
    "asset_policy_review",
    "lease_applicability_review",
    "book_tax_depreciation"
   ],
   "detection_stage": "after_authorized_initial_sync",
   "confirmation": "professional_review",
   "missing_evidence": "unknown"
  }
 ],
 "goal_tracks": [
  {
   "id": "steady_state",
   "priority_check_keys": [
    "bank_reconciliation",
    "entity_separation",
    "vendor_w9",
    "tax_recordkeeping"
   ],
   "priority_multiplier": 2,
   "other_multiplier": 1,
   "output": "baseline"
  },
  {
   "id": "ma_exit",
   "priority_check_keys": [
    "qoe",
    "historical_accrual",
    "ebitda_adjustments",
    "revenue_concentration"
   ],
   "priority_multiplier": 2,
   "other_multiplier": 1,
   "output": "vdr_readiness"
  },
  {
   "id": "system_integration",
   "priority_check_keys": [
    "coa_mapping",
    "master_ids",
    "intercompany",
    "subledger_cutoff"
   ],
   "priority_multiplier": 2,
   "other_multiplier": 1,
   "output": "cutover_plan"
  },
  {
   "id": "debt_covenants",
   "priority_check_keys": [
    "contractual_dscr",
    "ar_aging",
    "collateral",
    "interim_close"
   ],
   "priority_multiplier": 2,
   "other_multiplier": 1,
   "output": "lender_package"
  },
  {
   "id": "first_audit",
   "priority_check_keys": [
    "sod",
    "audit_evidence",
    "technical_memos",
    "source_linkage"
   ],
   "priority_multiplier": 2,
   "other_multiplier": 1,
   "output": "pbc_binder"
  }
 ],
 "diagnostics": {
  "layers": [
   "tech_stack_data_flow",
   "basis_entity_tax_hygiene",
   "archetype_stress_checks",
   "classified_findings"
  ],
  "result_factors": {
   "green": 1,
   "yellow": 0.5,
   "red": 0,
   "unknown": null,
   "not_applicable": null
  },
  "base_weight_default": 1,
  "score_formula": "100 * sum(tested_weight * factor) / sum(tested_weight)",
  "coverage_formula": "100 * sum(tested_weight) / sum(applicable_weight_including_unknown)",
  "zero_denominator": "not_scored",
  "base_check_keys": ["bank_reconciliation", "entity_separation", "vendor_w9", "tax_recordkeeping", "accrual_cutoff", "coa_mapping", "sod", "audit_evidence"],
  "proposed_min_coverage_percent": 80,
  "mandatory_blocker_overrides_score": true,
  "unknown_applicability_blocks_affected_release": true,
  "severity_not_changed_by_weight": true
 },
 "rule_contract": {
  "required": [
   "id",
   "check_id",
   "version",
   "authority",
   "effective_from",
   "applicability",
   "predicate",
   "evidence_requirements",
   "result_map",
   "base_weight",
   "blocking_policy",
   "task_templates",
   "tests",
   "approval"
  ],
  "allowed_operators": [
   "all",
   "any",
   "not",
   "eq",
   "gt",
   "gte",
   "lt",
   "lte",
   "exists",
   "in"
  ],
  "execution": "allowlisted typed evaluator; no eval or arbitrary SQL",
  "missing_fact": "unknown",
  "published_rule_changes": "new_version"
 },
 "example_rules": [
  {
   "id": "merchant_clearing_review",
   "version": 1,
   "authority": {
    "type": "approved_client_control",
    "reference": "merchant settlement reconciliation policy; pending approval"
   },
   "effective_from": null,
   "applicability": {
    "eq": [
     "flags.payment_processors",
     "confirmed_active"
    ]
   },
   "predicate": {
    "gt": [
     "evidence.unmatched_settlements_count",
     0
    ]
   },
   "evidence_requirements": [
    "bank_transactions",
    "processor_settlement_report",
    "gl_clearing_account"
   ],
   "result_map": {
    "true": "yellow",
    "false": "green",
    "missing": "unknown"
   },
   "base_weight": 1,
   "blocking_policy": "review_materiality_and_close_policy",
   "task_templates": [
    "reconcile_merchant_clearing"
   ],
   "tests": [
    {
     "input_count": 0,
     "expected": "green"
    },
    {
     "input_count": 2,
     "expected": "yellow"
    },
    {
     "input_count": null,
     "expected": "unknown"
    }
   ],
   "approval": null
  },
  {
   "id": "irc448c_threshold_review",
   "version": 1,
   "authority": {
    "type": "federal_tax",
    "reference": "IRC 448(c); IRS IRB 2025-45 and 2026-48"
   },
   "effective_from": "2026-01-01",
   "applicability": {
    "eq": [
     "tax_facts.threshold_review_required",
     true
    ]
   },
   "predicate": {
    "gt": [
     "tax_facts.reviewed_three_year_average",
     "tax_parameters.current_year_threshold"
    ]
   },
   "evidence_requirements": [
    "tax_year",
    "reviewed_gross_receipts",
    "aggregation_review",
    "tax_shelter_review"
   ],
   "result_map": {
    "true": "yellow",
    "false": "green",
    "missing": "unknown"
   },
   "base_weight": 2,
   "blocking_policy": "no_automatic_tax_method_change; professional_review_required",
   "task_templates": [
    "review_tax_accounting_method"
   ],
   "tests": [
    {
     "year": 2026,
     "average": 32000000,
     "expected": "green_threshold_check_only"
    },
    {
     "year": 2026,
     "average": 32000001,
     "expected": "yellow"
    },
    {
     "year": 2027,
     "average": 33000000,
     "expected": "green_threshold_check_only"
    }
   ],
   "approval": null
  }
 ],
 "handoff": {
  "key_fields": [
   "tenant_id",
   "entity_id",
   "engagement_id",
   "profile_revision",
   "scope_revision",
   "authorization_snapshot_hash",
   "sync_snapshot_hash",
   "rule_release_version",
   "goal"
  ],
  "canonical_hash": "sha256 canonical JSON with stable field ordering; exclude volatile timestamps",
  "modules": {
   "A": [
    "kickoff_memo_draft",
    "day_1_access_requests",
    "missing_documents",
    "discrepancy_alerts"
   ],
   "B": [
    "red_blockers",
    "yellow_structural_fixes",
    "governance_setup",
    "scope_change_review"
   ],
   "C": [
    "monthly_close_sop",
    "sod_routing",
    "period_lock_gates"
   ]
  },
  "task_scope_gate": "signed_scope_or_accepted_change_order",
  "automatic_external_send": false,
  "close_sop": [
   {
    "days": "1-3",
    "tasks": [
     "verify_uploads",
     "validate_source_completeness"
    ]
   },
   {
    "days": "4-7",
    "tasks": [
     "reconcile_bank_merchant_subledger"
    ]
   },
   {
    "days": "8-10",
    "tasks": [
     "prepare_applicable_accruals"
    ]
   },
   {
    "days": "11-12",
    "tasks": [
     "exception_review",
     "independent_approval",
     "period_lock_if_eligible"
    ]
   }
  ],
  "approvals": [
   "preparer",
   "reviewer",
   "approver"
  ],
  "distinct_actors": true,
  "same_evidence_revision": true
 },
 "legal_security_gates": {
  "engagement": "required_for_scoped_service",
  "irc7216": "purpose_recipient_data_scope_specific_if_applicable; consent_or_documented_exception",
  "efile_kba": "only_if_applicable_under_pub1345",
  "retention": "record_class_schedule_and_legal_hold; no blanket_7_year",
  "pre_live": [
   "tenant_isolation",
   "mfa",
   "vendor_review",
   "wisp_if_applicable",
   "encryption",
   "restore_test",
   "access_scope",
   "audit_integrity"
  ],
  "revocation": "deny_new_access_and_recheck_queued_jobs"
 },
 "implementation_note": "Draft structure and example rules only; full six-digit mapping, per-micro-profile rule definitions, thresholds, template texts, retention and legal applicability require review and test before activation."
});
