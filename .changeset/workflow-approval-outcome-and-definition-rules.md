---
"loopzero-sdk": minor
---

Workflows: a refused approval is now visible. A run resumed through a `decision: "approved"` step carries `approval: { stepId, approved }`, every decision stays in `stepResults` as a completed `suspend` result, and `workflowResumeTool` returns `{"status":"refused",...}` for a refusal instead of the held value. A decision payload that is not `{ approved: boolean }` now throws `WorkflowResumePayloadError` (code `workflow_resume_payload_invalid`) instead of a `ZodError`, and the snapshot stays resumable.

Workflow definitions take `rules` (`WorkflowDefinitionRules`: name and step-id patterns, `maxSteps`, `maxPromptLength`, `reservedNames`, `unknownKeys: "ignore"`) in `parseWorkflowDefinition`, `Workflow.fromDefinition` and `loadWorkflowDir`, and `approvalDecision` sets the decision mode of approval steps that do not set one. `loadWorkflowDir` now rejects a file whose workflow name an earlier file already took, naming both files. `Workflow.fromDefinition` documents its resume contract.
