/**
 * NovaPulse CRM - Single Disposition & Stage Rule Engine
 *
 * Replaces implicit sheet-era auto-mutations with ONE explicit rule table.
 * Evaluated strictly when a user saves a candidate change (never on read,
 * never on page load, never in background), returning derived field changes
 * so each automatic derivation is explicitly recorded in `audits`.
 */

import type { Candidate, ConnectStatus } from '../types';
import type { CallingDisposition, PipelineStage } from '../config.ts';

export interface SubDispositionRule {
  subDisposition: string;
  callStatus: string;
  pipelineStage?: PipelineStage;
  connectStatus?: ConnectStatus;
  defaultInterviewStatus?: string;
}

export interface DispositionRule {
  disposition: CallingDisposition;
  allowedSubDispositions: SubDispositionRule[];
  defaultCallStatus: string;
  defaultPipelineStage?: PipelineStage;
  defaultConnectStatus?: ConnectStatus;
}

export interface DerivedFieldChange {
  field: 'pipelineStage' | 'connectStatus' | 'callStatus' | 'subDisposition' | 'interviewStatus';
  label: string;
  previousValue: string;
  newValue: string;
  auditMessage: string;
}

/**
 * Canonical Disposition Rules mapping:
 * Disposition -> allowed Sub-Dispositions -> Call Status -> Pipeline Stage / Connect Status.
 * Editable in Firestore (`config/disposition_rules`), with this code table as canonical default.
 */
export const DEFAULT_DISPOSITION_RULES: readonly DispositionRule[] = [
  {
    disposition: 'Not Called',
    defaultCallStatus: '',
    allowedSubDispositions: []
  },
  {
    disposition: 'Interested',
    defaultCallStatus: 'Interested',
    defaultPipelineStage: 'Interested',
    defaultConnectStatus: 'Connect',
    allowedSubDispositions: [
      {
        subDisposition: 'Interested',
        callStatus: 'Interested',
        pipelineStage: 'Interested',
        connectStatus: 'Connect'
      },
      {
        subDisposition: 'Interview Schedule',
        callStatus: 'Lineup',
        pipelineStage: 'Interview Scheduled',
        connectStatus: 'Connect',
        defaultInterviewStatus: 'Pending'
      }
    ]
  },
  {
    disposition: 'Call Back',
    defaultCallStatus: 'Call Back',
    defaultPipelineStage: 'Callback',
    defaultConnectStatus: 'Connect',
    allowedSubDispositions: [
      {
        subDisposition: 'Call Back',
        callStatus: 'Call Back',
        pipelineStage: 'Callback',
        connectStatus: 'Connect'
      }
    ]
  },
  {
    disposition: 'Not Interested',
    defaultCallStatus: 'Not Interested',
    defaultPipelineStage: 'Not Interested / Closed',
    defaultConnectStatus: 'Connect',
    allowedSubDispositions: [
      { subDisposition: 'Salary Issue', callStatus: 'Not Interested', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' },
      { subDisposition: 'Location Issue', callStatus: 'Not Interested', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' },
      { subDisposition: 'Not Interested', callStatus: 'Not Interested', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' },
      { subDisposition: 'Working', callStatus: 'Not Interested', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' },
      { subDisposition: 'Other', callStatus: 'Not Interested', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' }
    ]
  },
  {
    disposition: 'Not Prospect',
    defaultCallStatus: 'Not Prospect',
    defaultPipelineStage: 'Not Interested / Closed',
    defaultConnectStatus: 'Connect',
    allowedSubDispositions: [
      { subDisposition: 'Not Eligible', callStatus: 'Not Prospect', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' },
      { subDisposition: 'Irrelevant Profile', callStatus: 'Not Prospect', pipelineStage: 'Not Interested / Closed', connectStatus: 'Connect' }
    ]
  },
  {
    disposition: 'Not Connected',
    defaultCallStatus: 'Not Reachable',
    defaultPipelineStage: 'Not Reachable',
    defaultConnectStatus: 'Not Connect',
    allowedSubDispositions: [
      { subDisposition: 'Ringing', callStatus: 'Ringing', pipelineStage: 'Not Reachable', connectStatus: 'Not Connect' },
      { subDisposition: 'Switched Off', callStatus: 'Switched Off', pipelineStage: 'Not Reachable', connectStatus: 'Not Connect' },
      { subDisposition: 'Not Reachable', callStatus: 'Not Reachable', pipelineStage: 'Not Reachable', connectStatus: 'Not Connect' },
      { subDisposition: 'Call Disconnected', callStatus: 'Call Disconnected', pipelineStage: 'Not Reachable', connectStatus: 'Not Connect' },
      { subDisposition: 'Busy', callStatus: 'Busy', pipelineStage: 'Not Reachable', connectStatus: 'Not Connect' }
    ]
  }
];

const LATER_STAGE_LOCK = new Set<string>([
  'Interview Scheduled',
  'Interview Attended',
  'Interview No Show',
  'Selected – Joining Pending',
  'Joined',
  'Rejected',
  'Dropped / Not Joined'
]);

export function getDispositionRule(
  disposition: string | null | undefined,
  rules: readonly DispositionRule[] = DEFAULT_DISPOSITION_RULES
): DispositionRule | undefined {
  const target = String(disposition || '').trim().toLowerCase();
  if (!target) return rules.find((r) => r.disposition === 'Not Called');
  return rules.find((r) => r.disposition.toLowerCase() === target);
}

export function getAllowedSubDispositions(
  disposition: string | null | undefined,
  rules: readonly DispositionRule[] = DEFAULT_DISPOSITION_RULES
): SubDispositionRule[] {
  return getDispositionRule(disposition, rules)?.allowedSubDispositions || [];
}

/**
 * Evaluates explicit disposition + HR assignment rules ONLY at save time.
 * Never mutates the input objects. Returns patch updates and explicit audit descriptions
 * for every derived field change.
 */
export function applyCandidateSaveRules(params: {
  existing?: Partial<Candidate> | null;
  incomingPatch: Partial<Candidate>;
  rules?: readonly DispositionRule[];
}): {
  resolvedPatch: Partial<Candidate>;
  derivedChanges: DerivedFieldChange[];
} {
  const { existing, incomingPatch, rules = DEFAULT_DISPOSITION_RULES } = params;
  const resolvedPatch: Partial<Candidate> = { ...incomingPatch };
  const derivedChanges: DerivedFieldChange[] = [];

  const prev = existing || {};
  const dispChanged =
    incomingPatch.callingDisposition !== undefined &&
    String(incomingPatch.callingDisposition || '').trim() !== String(prev.callingDisposition || '').trim();
  const subChanged =
    incomingPatch.subDisposition !== undefined &&
    String(incomingPatch.subDisposition || '').trim() !== String(prev.subDisposition || '').trim();
  const hrChanged =
    incomingPatch.assignedHR !== undefined &&
    String(incomingPatch.assignedHR || '').trim() !== String(prev.assignedHR || '').trim();

  const nextDisp = String(
    incomingPatch.callingDisposition !== undefined ? incomingPatch.callingDisposition : prev.callingDisposition || 'Not Called'
  ).trim() || 'Not Called';
  if (incomingPatch.callingDisposition === '' || (!existing && !incomingPatch.callingDisposition)) {
    resolvedPatch.callingDisposition = 'Not Called';
  }

  let nextSub = String(
    incomingPatch.subDisposition !== undefined ? incomingPatch.subDisposition : prev.subDisposition || ''
  ).trim();

  const rule = getDispositionRule(nextDisp, rules);

  // When disposition or sub-disposition is changed on save, apply explicit rule mapping
  if (dispChanged || subChanged) {
    if (rule) {
      let matchedSub = rule.allowedSubDispositions.find(
        (s) => s.subDisposition.toLowerCase() === nextSub.toLowerCase()
      );
      if (!matchedSub && rule.allowedSubDispositions.length > 0 && dispChanged) {
        matchedSub = rule.allowedSubDispositions[0];
        if (incomingPatch.subDisposition === undefined || incomingPatch.subDisposition === prev.subDisposition) {
          const prevVal = String(prev.subDisposition || '');
          if (matchedSub.subDisposition !== prevVal) {
            resolvedPatch.subDisposition = matchedSub.subDisposition;
            nextSub = matchedSub.subDisposition;
            derivedChanges.push({
              field: 'subDisposition',
              label: 'Sub-Disposition',
              previousValue: prevVal || '(blank)',
              newValue: matchedSub.subDisposition,
              auditMessage: `Sub-Disposition auto-set to "${matchedSub.subDisposition}" because Calling Disposition = "${rule.disposition}"`
            });
          }
        }
      } else if (rule.allowedSubDispositions.length === 0 && dispChanged && prev.subDisposition) {
        resolvedPatch.subDisposition = '';
        nextSub = '';
      }

      const targetCallStatus = matchedSub?.callStatus ?? rule.defaultCallStatus;
      if (
        incomingPatch.callStatus === undefined &&
        targetCallStatus !== String(prev.callStatus || '')
      ) {
        resolvedPatch.callStatus = targetCallStatus;
        derivedChanges.push({
          field: 'callStatus',
          label: 'Call Status',
          previousValue: String(prev.callStatus || '(blank)'),
          newValue: targetCallStatus || '(blank)',
          auditMessage: `Call Status auto-set to "${targetCallStatus || '(blank)'}" because Calling Disposition = "${rule.disposition}"${nextSub ? ` (${nextSub})` : ''}`
        });
      }

      const targetConnectStatus = matchedSub?.connectStatus ?? rule.defaultConnectStatus;
      if (
        incomingPatch.connectStatus === undefined &&
        targetConnectStatus &&
        targetConnectStatus !== String(prev.connectStatus || 'Pending')
      ) {
        resolvedPatch.connectStatus = targetConnectStatus;
        derivedChanges.push({
          field: 'connectStatus',
          label: 'Connect Status',
          previousValue: String(prev.connectStatus || 'Pending'),
          newValue: targetConnectStatus,
          auditMessage: `Connect Status auto-set to "${targetConnectStatus}" because Calling Disposition = "${rule.disposition}"${nextSub ? ` (${nextSub})` : ''}`
        });
      }

      const targetStage = matchedSub?.pipelineStage ?? rule.defaultPipelineStage;
      const currentStageBeforeSave = String(
        incomingPatch.pipelineStage !== undefined ? incomingPatch.pipelineStage : prev.pipelineStage || 'Unassigned'
      );
      const shouldSetStage =
        targetStage &&
        incomingPatch.pipelineStage === undefined &&
        !(targetStage === 'Interested' && LATER_STAGE_LOCK.has(currentStageBeforeSave)) &&
        targetStage !== currentStageBeforeSave;

      if (shouldSetStage && targetStage) {
        resolvedPatch.pipelineStage = targetStage;
        derivedChanges.push({
          field: 'pipelineStage',
          label: 'Pipeline Stage',
          previousValue: currentStageBeforeSave,
          newValue: targetStage,
          auditMessage: `Pipeline Stage auto-set to "${targetStage}" because Calling Disposition = "${rule.disposition}"${nextSub ? ` (${nextSub})` : ''}`
        });
      }

      if (
        matchedSub?.defaultInterviewStatus &&
        incomingPatch.interviewStatus === undefined &&
        !String(prev.interviewStatus || '').trim()
      ) {
        resolvedPatch.interviewStatus = matchedSub.defaultInterviewStatus;
        derivedChanges.push({
          field: 'interviewStatus',
          label: 'Interview Status',
          previousValue: '(blank)',
          newValue: matchedSub.defaultInterviewStatus,
          auditMessage: `Interview Status auto-set to "${matchedSub.defaultInterviewStatus}" because Sub-Disposition = "${nextSub}"`
        });
      }
    }
  }

  // Explicit HR assignment stage derivation (only when pipelineStage wasn't explicitly set by caller or disposition rule)
  if (hrChanged && resolvedPatch.pipelineStage === undefined) {
    const nextHr = String(incomingPatch.assignedHR || '').trim();
    const prevHr = String(prev.assignedHR || '').trim();
    const stageBeforeHr = String(prev.pipelineStage || '').trim();
    const hasHR = Boolean(nextHr && nextHr !== '-' && nextHr.toLowerCase() !== 'unassigned');
    const hadHR = Boolean(prevHr && prevHr !== '-' && prevHr.toLowerCase() !== 'unassigned');

    if (hasHR && (!stageBeforeHr || stageBeforeHr.toLowerCase() === 'unassigned')) {
      resolvedPatch.pipelineStage = 'Assigned – Not Called';
      derivedChanges.push({
        field: 'pipelineStage',
        label: 'Pipeline Stage',
        previousValue: stageBeforeHr || 'Unassigned',
        newValue: 'Assigned – Not Called',
        auditMessage: `Pipeline Stage auto-set to "Assigned – Not Called" because Assigned HR was set to "${nextHr}"`
      });
    } else if (!hasHR && hadHR && (!stageBeforeHr || stageBeforeHr === 'Assigned – Not Called')) {
      resolvedPatch.pipelineStage = 'Unassigned';
      derivedChanges.push({
        field: 'pipelineStage',
        label: 'Pipeline Stage',
        previousValue: stageBeforeHr || 'Assigned – Not Called',
        newValue: 'Unassigned',
        auditMessage: 'Pipeline Stage auto-set to "Unassigned" because Assigned HR was cleared'
      });
    }
  }

  // Initial creation fallback if pipelineStage not resolved yet
  if (!existing && !resolvedPatch.pipelineStage) {
    const nextHr = String(resolvedPatch.assignedHR || '').trim();
    const hasHR = Boolean(nextHr && nextHr !== '-' && nextHr.toLowerCase() !== 'unassigned');
    resolvedPatch.pipelineStage = hasHR ? 'Assigned – Not Called' : 'Unassigned';
  }

  return { resolvedPatch, derivedChanges };
}
