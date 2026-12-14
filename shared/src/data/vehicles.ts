export type VehicleType = 'dirt_bike' | 'sedan' | 'truck_4x4' | 'armored' | 'speedboat' | 'helicopter';

export interface SeatDef {
  /** Seat offset in vehicle local space (x right, y up, z forward). */
  offset: [number, number, number];
  driver: boolean;
  /** Passengers on this seat may lean out and fire their weapon. */
  canShoot: boolean;
}

export interface VehicleDef {
  type: VehicleType;
  name: string;
  domain: 'land' | 'water' | 'air';
  mass: number; // kg
  /** Chassis half extents (m). */
  half: [number, number, number];
  seats: SeatDef[];
  hull: number;
  /** Fraction of bullet damage the hull absorbs before it reaches passengers (0 = none). */
  armor: number;
  fuelCapacity: number; // litres
  fuelPerSecondAtFullThrottle: number;
  maxSpeed: number; // m/s
  engineForce: number; // N per driven wheel / thrust
  brakeForce: number;
  steerAngle: number; // rad
  wheels: { x: number; z: number; radius: number; driven: boolean; steer: boolean }[];
  suspension: { rest: number; stiffness: number; compression: number; relaxation: number; travel: number; maxForce: number };
  /** Base tyre friction slip, scaled by surface friction and weather. */
  grip: number;
  /** Off-road vehicles lose less grip on loose ground. */
  offroad: number;
  colors: { body: string; trim: string; glass: string };
  spawnWeight: number;
}

const susp = (rest: number, stiffness: number, travel = 0.3, maxForce = 1e5) => ({
  rest, stiffness, compression: 0.83 * 2 * Math.sqrt(stiffness) * 0.3, relaxation: 0.88 * 2 * Math.sqrt(stiffness) * 0.3, travel, maxForce,
});

export const VEHICLES: Record<VehicleType, VehicleDef> = {
  dirt_bike: {
    type: 'dirt_bike', name: 'Dirt Bike', domain: 'land', mass: 160, half: [0.35, 0.45, 1.0], hull: 300, armor: 0,
    seats: [{ offset: [0, 0.75, -0.1], driver: true, canShoot: false }, { offset: [0, 0.85, -0.65], driver: false, canShoot: true }],
    fuelCapacity: 12, fuelPerSecondAtFullThrottle: 0.05, maxSpeed: 32, engineForce: 900, brakeForce: 30, steerAngle: 0.5,
    wheels: [
      { x: -0.3, z: 0.85, radius: 0.36, driven: false, steer: true }, { x: 0.3, z: 0.85, radius: 0.36, driven: false, steer: true },
      { x: -0.3, z: -0.8, radius: 0.36, driven: true, steer: false }, { x: 0.3, z: -0.8, radius: 0.36, driven: true, steer: false },
    ],
    suspension: susp(0.35, 30, 0.3, 6000), grip: 2.2, offroad: 0.85, colors: { body: '#d35400', trim: '#222', glass: '#333' }, spawnWeight: 1.2,
  },
  sedan: {
    type: 'sedan', name: 'City Sedan', domain: 'land', mass: 1300, half: [0.95, 0.55, 2.2], hull: 900, armor: 0.1,
    seats: [
      { offset: [-0.45, 0.6, 0.2], driver: true, canShoot: false }, { offset: [0.45, 0.6, 0.2], driver: false, canShoot: true },
      { offset: [-0.45, 0.6, -0.8], driver: false, canShoot: true }, { offset: [0.45, 0.6, -0.8], driver: false, canShoot: true },
    ],
    fuelCapacity: 50, fuelPerSecondAtFullThrottle: 0.12, maxSpeed: 42, engineForce: 2600, brakeForce: 60, steerAngle: 0.55,
    wheels: [
      { x: -0.85, z: 1.4, radius: 0.38, driven: false, steer: true }, { x: 0.85, z: 1.4, radius: 0.38, driven: false, steer: true },
      { x: -0.85, z: -1.35, radius: 0.38, driven: true, steer: false }, { x: 0.85, z: -1.35, radius: 0.38, driven: true, steer: false },
    ],
    suspension: susp(0.4, 28, 0.3, 30000), grip: 2.4, offroad: 0.55, colors: { body: '#2e86de', trim: '#ddd', glass: '#9fd3ff' }, spawnWeight: 1.4,
  },
  truck_4x4: {
    type: 'truck_4x4', name: '4x4 Off-Roader', domain: 'land', mass: 2200, half: [1.05, 0.75, 2.5], hull: 1400, armor: 0.2,
    seats: [
      { offset: [-0.5, 0.9, 0.5], driver: true, canShoot: false }, { offset: [0.5, 0.9, 0.5], driver: false, canShoot: true },
      { offset: [-0.5, 1.2, -1.3], driver: false, canShoot: true }, { offset: [0.5, 1.2, -1.3], driver: false, canShoot: true },
    ],
    fuelCapacity: 80, fuelPerSecondAtFullThrottle: 0.18, maxSpeed: 36, engineForce: 3600, brakeForce: 90, steerAngle: 0.5,
    wheels: [
      { x: -1.0, z: 1.6, radius: 0.55, driven: true, steer: true }, { x: 1.0, z: 1.6, radius: 0.55, driven: true, steer: true },
      { x: -1.0, z: -1.6, radius: 0.55, driven: true, steer: false }, { x: 1.0, z: -1.6, radius: 0.55, driven: true, steer: false },
    ],
    suspension: susp(0.55, 24, 0.45, 50000), grip: 2.6, offroad: 1.0, colors: { body: '#6b8e23', trim: '#333', glass: '#a5d6a7' }, spawnWeight: 1.2,
  },
  armored: {
    type: 'armored', name: 'Armored Utility Vehicle', domain: 'land', mass: 6000, half: [1.2, 0.95, 2.8], hull: 4000, armor: 0.85,
    seats: [
      { offset: [-0.5, 1.0, 0.8], driver: true, canShoot: false }, { offset: [0.5, 1.0, 0.8], driver: false, canShoot: false },
      { offset: [0, 2.0, -0.6], driver: false, canShoot: true }, { offset: [0, 1.0, -1.5], driver: false, canShoot: false },
    ],
    fuelCapacity: 120, fuelPerSecondAtFullThrottle: 0.3, maxSpeed: 26, engineForce: 9000, brakeForce: 220, steerAngle: 0.45,
    wheels: [
      { x: -1.15, z: 1.8, radius: 0.6, driven: true, steer: true }, { x: 1.15, z: 1.8, radius: 0.6, driven: true, steer: true },
      { x: -1.15, z: -1.8, radius: 0.6, driven: true, steer: false }, { x: 1.15, z: -1.8, radius: 0.6, driven: true, steer: false },
    ],
    suspension: susp(0.55, 30, 0.4, 150000), grip: 2.6, offroad: 0.9, colors: { body: '#4b5320', trim: '#2b2b2b', glass: '#5a6b5a' }, spawnWeight: 0.4,
  },
  speedboat: {
    type: 'speedboat', name: 'Speedboat', domain: 'water', mass: 900, half: [1.0, 0.5, 2.6], hull: 700, armor: 0.05,
    seats: [
      { offset: [-0.4, 0.55, 0.3], driver: true, canShoot: false }, { offset: [0.4, 0.55, 0.3], driver: false, canShoot: true },
      { offset: [-0.4, 0.55, -1.0], driver: false, canShoot: true }, { offset: [0.4, 0.55, -1.0], driver: false, canShoot: true },
    ],
    fuelCapacity: 60, fuelPerSecondAtFullThrottle: 0.15, maxSpeed: 30, engineForce: 14000, brakeForce: 0, steerAngle: 0.6,
    wheels: [], suspension: susp(0, 0), grip: 0, offroad: 0, colors: { body: '#ecf0f1', trim: '#c0392b', glass: '#a0d8ff' }, spawnWeight: 1,
  },
  helicopter: {
    type: 'helicopter', name: 'Scout Helicopter', domain: 'air', mass: 1400, half: [1.0, 0.9, 2.2], hull: 900, armor: 0.1,
    seats: [
      { offset: [0, 0.5, 0.8], driver: true, canShoot: false }, { offset: [-0.8, 0.5, -0.4], driver: false, canShoot: true },
      { offset: [0.8, 0.5, -0.4], driver: false, canShoot: true }, { offset: [0, 0.5, -0.4], driver: false, canShoot: false },
    ],
    fuelCapacity: 90, fuelPerSecondAtFullThrottle: 0.25, maxSpeed: 55, engineForce: 21000, brakeForce: 0, steerAngle: 0,
    wheels: [], suspension: susp(0, 0), grip: 0, offroad: 0, colors: { body: '#34495e', trim: '#f1c40f', glass: '#85c1e9' }, spawnWeight: 0.35,
  },
};
export const VEHICLE_TYPES = Object.keys(VEHICLES) as VehicleType[];
export const VEHICLE_INDEX: Record<VehicleType, number> = Object.fromEntries(VEHICLE_TYPES.map((t, i) => [t, i])) as Record<VehicleType, number>;

/** Glider used for the aerial drop-in (part of the player state, not a world vehicle). */
export const GLIDER = { forwardSpeed: 14, sinkRate: 3.2, turnRate: 1.6, deployHeight: 6 } as const;
