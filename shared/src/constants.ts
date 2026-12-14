/**
 * Engine-wide constants shared by client, server and workers.
 * 1 block = 1 metre, so every physics constant is in SI units.
 */
export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 128;
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * CHUNK_HEIGHT;

/** The battle royale map is bounded: MAP_CHUNKS x MAP_CHUNKS chunks, centred on the origin. */
export const MAP_CHUNKS = 128;
export const MAP_SIZE = MAP_CHUNKS * CHUNK_SIZE; // 2048 blocks (2.048 km) per side
export const MAP_HALF = MAP_SIZE / 2;

export const WATER_LEVEL = 40;
export const SNOW_LINE = 92;
export const DEFAULT_SEED = 1337;

export const PHYSICS = {
  gravity: 9.81, // m/s^2
  airDensity: 1.225, // kg/m^3 (used by ballistics from milestone 2)
  waterDensity: 1000, // kg/m^3
  fixedStep: 1 / 60, // client physics step
} as const;

export const PLAYER = {
  radius: 0.3,
  height: 1.8,
  crouchHeight: 1.5,
  eyeHeight: 1.62,
  crouchEyeHeight: 1.32,
  massKg: 80,
  walkSpeed: 4.3,
  sprintSpeed: 6.6,
  crouchSpeed: 1.9,
  swimSpeed: 2.6,
  groundAccel: 45,
  airAccel: 7,
  groundFriction: 12,
  jumpHeight: 1.2, // metres, converted to an initial velocity via sqrt(2gh)
  maxHealth: 100,
  maxStamina: 100,
  staminaSprintDrain: 14, // per second
  staminaJumpCost: 10,
  staminaRegen: 18, // per second, after a short delay
  staminaRegenDelay: 1.0,
  /** Impact speed (m/s) above which landing hurts: ~4.3 m of free fall. */
  safeFallSpeed: 9.2,
  fallDamagePerMs: 6.5, // hp per m/s over the safe speed
  maxBreath: 12, // seconds underwater before drowning damage
  drownDamagePerSec: 8,
  /** Body density relative to water; slightly under 1 so a relaxed swimmer floats. */
  relativeDensity: 0.97,
  waterDrag: 2.4, // 1/s linear drag coefficient in water
  /** Carry weight (kg) the player can hold before encumbrance kicks in. */
  baseCarryKg: 25,
  maxCarryKg: 60,
} as const;

/** Day/night: a full day lasts this many real seconds. */
export const DAY_LENGTH_SECONDS = 20 * 60;

export const NET = {
  defaultPort: 8787,
  tickRate: 30,
  protocolVersion: 1,
} as const;
