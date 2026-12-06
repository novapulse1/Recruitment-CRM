import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  PIPELINE_STAGES,
  STAGE_DEFINITIONS,
  DEFAULT_CALLING_DISPOSITIONS,
  DEFAULT_SUB_DISPOSITIONS,
  DEFAULT_INTERVIEW_STATUSES,
  type PipelineStage
} from '../config.ts';

describe('Pipeline Stages Configuration', () => {
  it('contains the 14 verified operational recruitment stages (excluding DUPLICATE HOLD)', () => {
    assert.strictEqual(PIPELINE_STAGES.length, 14);

    const expectedStages: PipelineStage[] = [
      'Unassigned',
      'Assigned – Not Called',
      'Callback',
      'Not Reachable',
      'Interested',
      'Interview Scheduled',
      'Interview Attended',
      'Interview No Show',
      'Not Interested / Closed',
      'Selected – Joining Pending',
      'Joined',
      'On Hold',
      'Rejected',
      'Dropped / Not Joined'
    ];

    expectedStages.forEach((stage) => {
      assert.ok(
        PIPELINE_STAGES.includes(stage),
        `Pipeline stages must include '${stage}'`
      );
    });
    assert.ok(!PIPELINE_STAGES.includes('DUPLICATE HOLD' as any), 'DUPLICATE HOLD stage must be removed');
  });

  it('defines valid badge classes, labels, and categories for every stage', () => {
    PIPELINE_STAGES.forEach((stage) => {
      const def = STAGE_DEFINITIONS[stage];
      assert.ok(def, `Stage definition missing for '${stage}'`);
      assert.strictEqual(def.id, stage);
      assert.ok(typeof def.label === 'string' && def.label.length > 0);
      assert.ok(typeof def.badgeClass === 'string' && def.badgeClass.length > 0);
      assert.ok(
        ['sourcing', 'contact', 'drop', 'interview', 'offer', 'joined', 'hold'].includes(def.category),
        `Category '${def.category}' for stage '${stage}' must be valid`
      );
    });
  });

  it('verifies Calling Disposition options include Not Called and exclude Interview Schedule', () => {
    const disps: readonly string[] = DEFAULT_CALLING_DISPOSITIONS;
    assert.strictEqual(disps.length, 6);
    assert.ok(disps.includes('Not Called'));
    assert.ok(disps.includes('Interested'));
    assert.ok(disps.includes('Not Interested'));
    assert.ok(disps.includes('Call Back'));
    assert.ok(disps.includes('Not Prospect'));
    assert.ok(disps.includes('Not Connected'));
    assert.ok(!disps.includes('Interview Schedule'), 'Interview Schedule must be removed from Calling Disposition');
  });

  it('verifies Sub-Disposition options for Interested and Not Interested', () => {
    const interestedSubs = DEFAULT_SUB_DISPOSITIONS
      .filter((s) => s.parentDisposition === 'Interested')
      .map((s) => s.option);
    assert.deepStrictEqual(interestedSubs.sort(), ['Interested', 'Interview Schedule'].sort());

    const notInterestedSubs = DEFAULT_SUB_DISPOSITIONS
      .filter((s) => s.parentDisposition === 'Not Interested')
      .map((s) => s.option);
    assert.ok(notInterestedSubs.includes('Working'), 'Not Interested must include Working');
    assert.ok(notInterestedSubs.includes('Other'), 'Not Interested must include Other');
    assert.ok(notInterestedSubs.includes('Salary Issue'));
    assert.ok(notInterestedSubs.includes('Location Issue'));
    assert.ok(notInterestedSubs.includes('Not Interested'));
  });

  it('verifies Interview Status options exclude Not Responding and include Other', () => {
    const statuses: readonly string[] = DEFAULT_INTERVIEW_STATUSES;
    assert.strictEqual(statuses.length, 5);
    assert.ok(statuses.includes('Pending'));
    assert.ok(statuses.includes('Attended'));
    assert.ok(statuses.includes('Rescheduled'));
    assert.ok(statuses.includes('Drop After Lineup'));
    assert.ok(statuses.includes('Other'));
    assert.ok(!statuses.includes('Not Responding'), 'Not Responding must be removed from Interview Status');
  });
});
