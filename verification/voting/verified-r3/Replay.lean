import ApprovalBoundary
open ApprovalBoundary
namespace Replay
theorem stable_states : stable.states = [(true, true), (true, true), (true, true), (true, true), (true, true), (true, true), (true, true), (true, true)] := rfl
theorem stable_reads : stable.reads = ((true, true), (true, true)) := rfl
theorem stable_outcome : stable.outcome = (true, true) := rfl
theorem aba_states : aba.states = [(true, false), (false, false), (false, true), (false, false), (true, false), (false, false), (false, true), (false, true)] := rfl
theorem aba_reads : aba.reads = ((true, true), (true, true)) := rfl
theorem aba_outcome : aba.outcome = (true, false) := rfl
theorem late_states : late.states = [(true, true), (true, true), (true, true), (true, true), (true, true), (true, true), (true, true), (false, true)] := rfl
theorem late_reads : late.reads = ((true, true), (true, true)) := rfl
theorem late_outcome : late.outcome = (true, false) := rfl
end Replay
#print axioms ApprovalBoundary.approval_sources
#print axioms ApprovalBoundary.approved_observation
#print axioms ApprovalBoundary.approved_with_current_inputs
#print axioms ApprovalBoundary.common_discovery_cut
#print axioms ApprovalBoundary.stable_approval
#print axioms ApprovalBoundary.aba_witness
#print axioms ApprovalBoundary.late_witness
#print axioms ApprovalBoundary.approval_does_not_imply_ready
#print axioms ApprovalBoundary.ready_without_approval
#print axioms ApprovalBoundary.indistinguishable
#print axioms Replay.stable_states
#print axioms Replay.stable_reads
#print axioms Replay.stable_outcome
#print axioms Replay.aba_states
#print axioms Replay.aba_reads
#print axioms Replay.aba_outcome
#print axioms Replay.late_states
#print axioms Replay.late_reads
#print axioms Replay.late_outcome
