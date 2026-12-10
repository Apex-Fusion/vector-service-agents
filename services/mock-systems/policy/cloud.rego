# services/mock-systems/policy/cloud.rego
# The rules of a cloud system of the mock service, for Open Policy Agent. The service asks this policy for a call of a tenant whose decider is `opa`, after the token of the call passed
# and after the service read each source: the tables of the tenant, the verdict record, the approval and the quota. The input holds these facts and no other: no token, no proof and no
# certificate. The policy reads nothing but its input: it makes no call and it holds no data.
#
# The answer is `decision`, and it has one of two shapes: `{"allow": true}`, or `{"allow": false, "code": "<code>"}` with the code of the first rule that failed. The order is the order
# of the built-in decision of the service (src/cloud.ts):
#   1. the plan fits the address and the tables of the tenant (`plan_mismatch`);
#   2. the plan has a verdict record (`verdict_missing`), the record is good (the code of the verdict check), and its verdict is not `deny` (`verdict_denied`);
#   3. a plan for production, and a plan of the cost class `high`, has an approval (`approval_not_found`) that passed the approval check (the code of the check);
#   4. the quota of the tenant for the resource class takes the units of the size (`quota_exceeded`).
# An input that is not of the shape that the service sends has no decision. The service reads an answer with no decision as a decider that it could not ask, and it refuses the call.
# A pass is never the rest: `allowed` names each rule that must hold.
package cloud

environments := {"dev", "prod"}

classes := {"compute", "database"}

cost_classes := {"low", "high"}

verdicts := {"allow", "needs_approval", "deny"}

verdict_codes := {"verdict_missing", "verdict_invalid", "verdict_wrong_assurer", "verdict_wrong_plan", "verdict_denied"}

approval_codes := {
	"approval_not_found", "approval_wrong_type", "approval_wrong_subject", "approval_wrong_issuer",
	"approval_revoked", "approval_expired", "approval_issuer_invalid", "approval_digest_mismatch",
}

# The decision. The refusal comes first: a call that a rule refuses is never allowed.
decision := {"allow": false, "code": code} if {
	well_formed
	code := refusal
} else := {"allow": true} if {
	well_formed
	allowed
}

# The first rule that failed, in the order of the service.
refusal := "plan_mismatch" if {
	not plan_fits
} else := "verdict_missing" if {
	input.verdict.state == "missing"
} else := input.verdict.code if {
	input.verdict.state == "refused"
} else := "verdict_denied" if {
	input.verdict.verdict == "deny"
} else := "approval_not_found" if {
	needs_approval
	input.approval.state == "missing"
} else := input.approval.code if {
	needs_approval
	input.approval.state == "refused"
} else := "quota_exceeded" if {
	input.quota.used + input.priced.units > input.quota.units
}

# Each rule that must hold for a call that is allowed.
allowed if {
	plan_fits
	input.verdict.state == "good"
	input.verdict.verdict in {"allow", "needs_approval"}
	approval_holds
	input.quota.used + input.priced.units <= input.quota.units
}

# The labels of a plan are never trusted: the address and the tables of the tenant decide. A size that the tenant does not have has no line in the tables (`priced` is null).
plan_fits if {
	input.plan.environment == input.address.environment
	input.plan.class == input.address.class
	input.priced.class == input.address.class
	input.plan.cost_class == input.priced.cost_class
}

# The address and the price table say whether a plan needs an approval. No label of the plan and no verdict decides it.
needs_approval if input.address.environment == "prod"

needs_approval if input.priced.cost_class == "high"

approval_holds if not needs_approval

approval_holds if {
	needs_approval
	input.approval.state == "good"
}

# The shape of the input that the service sends. Each fact is there, and each is a value of its list.
well_formed if {
	object.keys(input) == {"address", "plan", "priced", "verdict", "approval", "quota"}
	object.keys(input.address) == {"environment", "class"}
	input.address.environment in environments
	input.address.class in classes
	object.keys(input.plan) == {"template", "size", "class", "environment", "cost_class"}
	is_string(input.plan.template)
	is_string(input.plan.size)
	input.plan.class in classes
	input.plan.environment in environments
	input.plan.cost_class in cost_classes
	priced_well_formed
	verdict_well_formed
	approval_well_formed
	object.keys(input.quota) == {"units", "used"}
	whole(input.quota.units)
	whole(input.quota.used)
}

priced_well_formed if input.priced == null

priced_well_formed if {
	object.keys(input.priced) == {"class", "units", "cost_class"}
	input.priced.class in classes
	whole(input.priced.units)
	input.priced.cost_class in cost_classes
}

verdict_well_formed if input.verdict == {"state": "missing"}

verdict_well_formed if {
	object.keys(input.verdict) == {"state", "verdict"}
	input.verdict.state == "good"
	input.verdict.verdict in verdicts
}

verdict_well_formed if {
	object.keys(input.verdict) == {"state", "code"}
	input.verdict.state == "refused"
	input.verdict.code in verdict_codes
}

approval_well_formed if input.approval == {"state": "missing"}

approval_well_formed if input.approval == {"state": "good"}

approval_well_formed if {
	object.keys(input.approval) == {"state", "code"}
	input.approval.state == "refused"
	input.approval.code in approval_codes
}

# A whole number that is not negative: units of a quota.
whole(value) if {
	is_number(value)
	value >= 0
	value == floor(value)
}
