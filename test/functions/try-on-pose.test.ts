import {
  matchingTryOnPoses,
  posePromptText,
  selectTryOnPose,
  TRY_ON_POSE_IDS,
  TRY_ON_POSE_NEGATIVE_INSTRUCTION,
  TRY_ON_POSE_SHARED_FRAMING,
  TRY_ON_POSES,
  tryOnPoseIndex,
} from '../../src/functions/processing/try-on-pose';

describe('try-on pose catalog (WARDROBE-304)', () => {
  it('has five stable ids in a typed catalog', () => {
    expect(TRY_ON_POSE_IDS).toEqual([
      'three_quarter_hand_on_hip',
      'three_quarter_weight_shift',
      'slight_turn_mid_step',
      'three_quarter_over_shoulder',
      'relaxed_arms_angled',
    ]);
    expect(TRY_ON_POSES.map((pose) => pose.id)).toEqual([...TRY_ON_POSE_IDS]);
  });

  it('puts shared framing and negatives on every pose text', () => {
    for (const pose of TRY_ON_POSES) {
      const text = posePromptText(pose);
      expect(text).toContain(pose.stance);
      expect(text).toContain(TRY_ON_POSE_SHARED_FRAMING);
      expect(text).toContain('head to feet');
      expect(text).toMatch(/20-30 degrees/);
      expect(text).toContain('hips');
      expect(text).toContain('waist');
      expect(text).toContain('chest');
    }
    expect(TRY_ON_POSE_NEGATIVE_INSTRUCTION).toContain('dead-on front');
    expect(TRY_ON_POSE_NEGATIVE_INSTRUCTION).toContain(
      'cross the arms over the chest',
    );
    expect(TRY_ON_POSE_NEGATIVE_INSTRUCTION).toContain('Do not sit');
    expect(TRY_ON_POSE_NEGATIVE_INSTRUCTION).toContain('crop the framing');
  });

  it('selects the same pose for the same render id', () => {
    const seed = 'rend_same01abcd';
    expect(selectTryOnPose(seed)).toEqual(selectTryOnPose(seed));
    expect(tryOnPoseIndex(seed)).toBe(tryOnPoseIndex(seed));
  });

  it('spreads different render ids across the catalog', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 80; i += 1) {
      seen.add(selectTryOnPose(`rend_${i}`).id);
    }
    expect(seen.size).toBe(TRY_ON_POSES.length);
  });

  it('treats a missing seed as a stable fallback', () => {
    expect(selectTryOnPose(undefined)).toEqual(selectTryOnPose(''));
    expect(selectTryOnPose('  ')).toEqual(selectTryOnPose(undefined));
  });

  it('matches exactly one catalog stance in a prompt', () => {
    const pose = TRY_ON_POSES[1];
    const prompt = `Pose:\n- ${posePromptText(pose)}\n- ${TRY_ON_POSE_NEGATIVE_INSTRUCTION}`;
    expect(matchingTryOnPoses(prompt)).toEqual([pose]);
  });
});
