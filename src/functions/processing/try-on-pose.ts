import { createHash } from 'crypto';

/**
 * WARDROBE-304 — one natural full-body fashion pose per try-on, chosen
 * deterministically from the render id. Shared by item, wish, and outfit.
 * One image only — not a multi-angle front/side pair.
 */

export const TRY_ON_POSE_IDS = [
  'three_quarter_hand_on_hip',
  'three_quarter_weight_shift',
  'slight_turn_mid_step',
  'three_quarter_over_shoulder',
  'relaxed_arms_angled',
] as const;

export type TryOnPoseId = (typeof TRY_ON_POSE_IDS)[number];

export interface TryOnPose {
  id: TryOnPoseId;
  /** Distinct stance. Framing and negatives are appended separately. */
  stance: string;
}

export const TRY_ON_POSES: readonly TryOnPose[] = [
  {
    id: 'three_quarter_hand_on_hip',
    stance: 'three-quarter turn with a hand on the hip',
  },
  {
    id: 'three_quarter_weight_shift',
    stance: 'three-quarter turn with weight on one leg',
  },
  {
    id: 'slight_turn_mid_step',
    stance: 'slight turn mid-step',
  },
  {
    id: 'three_quarter_over_shoulder',
    stance: 'three-quarter turn looking over the shoulder',
  },
  {
    id: 'relaxed_arms_angled',
    stance: 'relaxed arms, standing at a slight angle',
  },
];

export const TRY_ON_POSE_SHARED_FRAMING =
  'Full body from head to feet, turned about 20-30 degrees from the camera, with the silhouette at the hips, waist, and chest clearly visible.';

export const TRY_ON_POSE_NEGATIVE_INSTRUCTION =
  'Do not use a dead-on front pose. Do not cross the arms over the chest. Do not sit. Do not crop the framing.';

const FALLBACK_POSE_SEED = 'try-on';

export function posePromptText(pose: TryOnPose): string {
  return `${pose.stance}. ${TRY_ON_POSE_SHARED_FRAMING}`;
}

export function buildTryOnPosePromptLines(pose: TryOnPose): readonly string[] {
  return [
    'Pose:',
    `- ${posePromptText(pose)}`,
    `- ${TRY_ON_POSE_NEGATIVE_INSTRUCTION}`,
  ];
}

export function selectTryOnPose(seed: string | undefined): TryOnPose {
  const index = tryOnPoseIndex(seed);
  const pose = TRY_ON_POSES[index];
  if (!pose) {
    return TRY_ON_POSES[0];
  }
  return pose;
}

export function tryOnPoseIndex(seed: string | undefined): number {
  const key = (seed ?? '').trim() || FALLBACK_POSE_SEED;
  const digest = createHash('sha256').update(key, 'utf8').digest();
  return digest.readUInt32BE(0) % TRY_ON_POSES.length;
}

export function matchingTryOnPoses(prompt: string): TryOnPose[] {
  return TRY_ON_POSES.filter((pose) => prompt.includes(pose.stance));
}
