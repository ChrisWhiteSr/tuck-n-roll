import type { TimeOfDay, TrackId } from '../types';
import { CA84_REAL_DATA } from './ca84Data';

export interface TrackControlPoint {
  x: number;
  y: number;
  z: number;
  bankDeg: number;
  roadWidth?: number;
}

export interface TrackCatalogEntry {
  id: TrackId;
  name: string;
  subtitle: string;
  location: string;
  defaultTimeOfDay: TimeOfDay;
  lengthLabel: string;
  difficulty: string;
  description: string;
  accentColor: string;
  previewImage: string;
}

export interface TrackDefinition extends TrackCatalogEntry {
  roadWidth: number;
  targetLengthM: number;
  points: TrackControlPoint[];
  isPointToPoint?: boolean;
  tunnelStartU?: number;
  tunnelEndU?: number;
  bridgeStartU?: number;
  bridgeEndU?: number;
}

const PACIFIC_POINTS: TrackControlPoint[] = [
  { x: -250, y: 44.05, z: -365, bankDeg: 0.85 },
  { x: -250, y: 44.46, z: -277.74, bankDeg: -0.24 },
  { x: -250, y: 44.89, z: -190.49, bankDeg: 0 },
  { x: -250, y: 45.3, z: -103.23, bankDeg: 0 },
  { x: -250, y: 45.69, z: -15.97, bankDeg: 0 },
  { x: -250, y: 46.04, z: 71.28, bankDeg: 0 },
  { x: -250, y: 46.44, z: 158.54, bankDeg: 0 },
  { x: -250, y: 47.12, z: 245.8, bankDeg: 0 },
  { x: -250, y: 48.49, z: 333.05, bankDeg: -0.13 },
  { x: -250, y: 51, z: 420.31, bankDeg: 0.29 },
  { x: -238.64, y: 54.88, z: 506.28, bankDeg: 1.72 },
  { x: -192.94, y: 59.92, z: 579.8, bankDeg: 1.5 },
  { x: -120.45, y: 65.58, z: 627.07, bankDeg: 1.68 },
  { x: -34.77, y: 71.29, z: 640, bankDeg: 0.35 },
  { x: 52.49, y: 76.63, z: 640, bankDeg: -0.16 },
  { x: 139.75, y: 81.35, z: 640, bankDeg: -0.05 },
  { x: 227.01, y: 85.32, z: 640, bankDeg: -0.1 },
  { x: 313.84, y: 88.44, z: 635.02, bankDeg: 2 },
  { x: 387.89, y: 90.66, z: 591.1, bankDeg: 2.18 },
  { x: 427.15, y: 91.93, z: 514.47, bankDeg: 1.4 },
  { x: 435.71, y: 92.23, z: 427.68, bankDeg: -0.31 },
  { x: 442.15, y: 91.54, z: 340.67, bankDeg: 0.2 },
  { x: 443.86, y: 89.88, z: 253.45, bankDeg: 0.24 },
  { x: 439.91, y: 87.3, z: 166.29, bankDeg: 0.15 },
  { x: 432.12, y: 83.83, z: 79.39, bankDeg: 0.03 },
  { x: 423.46, y: 79.55, z: -7.44, bankDeg: -0.12 },
  { x: 417.44, y: 74.56, z: -94.48, bankDeg: -0.21 },
  { x: 416.36, y: 69.01, z: -181.71, bankDeg: -0.22 },
  { x: 420.7, y: 63.16, z: -268.84, bankDeg: -0.15 },
  { x: 428.77, y: 57.45, z: -355.72, bankDeg: -0.13 },
  { x: 437.29, y: 52.43, z: -442.56, bankDeg: 0.3 },
  { x: 429.66, y: 48.57, z: -521.98, bankDeg: 7.34 },
  { x: 348.21, y: 46.07, z: -540, bankDeg: 0.33 },
  { x: 260.96, y: 44.73, z: -540, bankDeg: -0.21 },
  { x: 173.7, y: 44.11, z: -540, bankDeg: 0 },
  { x: 86.44, y: 43.81, z: -540, bankDeg: -0.01 },
  { x: -0.81, y: 43.62, z: -540, bankDeg: -0.28 },
  { x: -88.06, y: 43.5, z: -539.47, bankDeg: 1.21 },
  { x: -169.9, y: 43.53, z: -511.95, bankDeg: 1.88 },
  { x: -228.61, y: 43.72, z: -448.66, bankDeg: 1.93 }
];

const ALPEN_POINTS: TrackControlPoint[] = [
  { x: -300, y: 838, z: -422, bankDeg: 0.97 },
  { x: -300, y: 842.3, z: -364.24, bankDeg: -0.21 },
  { x: -300, y: 846.52, z: -306.47, bankDeg: 0 },
  { x: -300, y: 850.55, z: -248.71, bankDeg: 0 },
  { x: -300, y: 854.32, z: -190.94, bankDeg: 0 },
  { x: -300, y: 857.76, z: -133.18, bankDeg: 0 },
  { x: -300, y: 860.8, z: -75.41, bankDeg: 0 },
  { x: -300, y: 863.39, z: -17.65, bankDeg: 0 },
  { x: -300, y: 865.5, z: 40.11, bankDeg: 0 },
  { x: -300, y: 867.08, z: 97.88, bankDeg: 0 },
  { x: -300, y: 868.15, z: 155.64, bankDeg: 0 },
  { x: -300, y: 868.7, z: 213.41, bankDeg: 0 },
  { x: -300, y: 868.75, z: 271.17, bankDeg: 0 },
  { x: -300, y: 868.34, z: 328.94, bankDeg: 0 },
  { x: -300, y: 867.51, z: 386.7, bankDeg: -0.01 },
  { x: -300, y: 866.3, z: 444.46, bankDeg: -0.21 },
  { x: -299.63, y: 864.78, z: 502.22, bankDeg: 1.28 },
  { x: -284.64, y: 863, z: 557.63, bankDeg: 1.91 },
  { x: -249.69, y: 861.04, z: 603.17, bankDeg: 1.8 },
  { x: -200.03, y: 858.96, z: 631.97, bankDeg: 1.99 },
  { x: -143.15, y: 856.81, z: 640, bankDeg: 0.76 },
  { x: -85.39, y: 854.65, z: 640, bankDeg: -1.62 },
  { x: -29.33, y: 852.52, z: 651.63, bankDeg: 1 },
  { x: 27.86, y: 850.47, z: 653.12, bankDeg: 2.22 },
  { x: 82.62, y: 848.53, z: 634.92, bankDeg: -0.76 },
  { x: 138.98, y: 846.7, z: 624.25, bankDeg: -2.54 },
  { x: 194.89, y: 845, z: 637.58, bankDeg: -0.64 },
  { x: 250, y: 843.42, z: 654.42, bankDeg: 4.42 },
  { x: 299.16, y: 841.96, z: 632.46, bankDeg: 1.79 },
  { x: 338.29, y: 840.58, z: 592.19, bankDeg: -0.23 },
  { x: 371.59, y: 839.28, z: 549.91, bankDeg: 3.86 },
  { x: 375, y: 838, z: 492.42, bankDeg: -0.16 },
  { x: 375, y: 836.72, z: 434.66, bankDeg: -0.06 },
  { x: 375, y: 835.42, z: 376.89, bankDeg: 0 },
  { x: 375, y: 834.04, z: 319.13, bankDeg: 0 },
  { x: 375, y: 832.58, z: 261.36, bankDeg: 0 },
  { x: 375, y: 831, z: 203.6, bankDeg: 0 },
  { x: 375, y: 829.3, z: 145.84, bankDeg: 0 },
  { x: 375, y: 827.47, z: 88.07, bankDeg: 0 },
  { x: 375, y: 825.53, z: 30.31, bankDeg: 0 },
  { x: 375, y: 823.48, z: -27.46, bankDeg: 0 },
  { x: 375, y: 821.35, z: -85.22, bankDeg: 0 },
  { x: 375, y: 819.19, z: -142.98, bankDeg: 0 },
  { x: 375, y: 817.04, z: -200.75, bankDeg: 0 },
  { x: 375, y: 814.96, z: -258.51, bankDeg: 0 },
  { x: 375, y: 813, z: -316.28, bankDeg: 0 },
  { x: 375, y: 811.22, z: -374.04, bankDeg: 0 },
  { x: 375, y: 809.7, z: -431.81, bankDeg: -0.13 },
  { x: 375, y: 808.49, z: -489.57, bankDeg: -0.01 },
  { x: 367.69, y: 807.66, z: -545.73, bankDeg: 7.64 },
  { x: 314.44, y: 807.25, z: -560, bankDeg: 0.84 },
  { x: 256.68, y: 807.3, z: -560, bankDeg: -0.25 },
  { x: 198.91, y: 807.85, z: -560, bankDeg: 0 },
  { x: 141.15, y: 808.92, z: -560, bankDeg: 0 },
  { x: 83.38, y: 810.5, z: -560, bankDeg: 0 },
  { x: 25.62, y: 812.61, z: -560, bankDeg: 0 },
  { x: -32.15, y: 815.2, z: -560, bankDeg: 0 },
  { x: -89.91, y: 818.24, z: -560, bankDeg: -0.12 },
  { x: -147.67, y: 821.68, z: -560, bankDeg: 0.39 },
  { x: -204.72, y: 825.45, z: -553.17, bankDeg: 2.13 },
  { x: -254.35, y: 829.48, z: -524.48, bankDeg: 1.94 },
  { x: -288.02, y: 833.7, z: -478.07, bankDeg: 2.12 }
];

const TOKYO_POINTS: TrackControlPoint[] = [
  { x: -330, y: 24, z: -432, bankDeg: 1.97 },
  { x: -332.86, y: 24.53, z: -359.75, bankDeg: -0.45 },
  { x: -335.61, y: 25.06, z: -287.5, bankDeg: 0.02 },
  { x: -338.12, y: 25.57, z: -215.24, bankDeg: 0.04 },
  { x: -340.28, y: 26.06, z: -142.97, bankDeg: 0.04 },
  { x: -342.01, y: 26.52, z: -70.69, bankDeg: 0.05 },
  { x: -343.22, y: 26.94, z: 1.61, bankDeg: 0.06 },
  { x: -343.88, y: 27.32, z: 73.91, bankDeg: 0.06 },
  { x: -343.95, y: 27.65, z: 146.21, bankDeg: 0.06 },
  { x: -343.42, y: 27.93, z: 218.52, bankDeg: 0.06 },
  { x: -342.32, y: 28.15, z: 290.81, bankDeg: 0.05 },
  { x: -340.71, y: 28.31, z: 363.1, bankDeg: -0.01 },
  { x: -338.63, y: 28.4, z: 435.37, bankDeg: -0.19 },
  { x: -333.9, y: 28.43, z: 507.42, bankDeg: 2.63 },
  { x: -308.1, y: 28.4, z: 574.55, bankDeg: 2.75 },
  { x: -260.57, y: 28.31, z: 628.54, bankDeg: 2.5 },
  { x: -197.72, y: 28.15, z: 663.55, bankDeg: 2.83 },
  { x: -126.82, y: 27.93, z: 675.94, bankDeg: 1.04 },
  { x: -54.56, y: 27.65, z: 678.18, bankDeg: -0.81 },
  { x: 17.49, y: 27.32, z: 684.17, bankDeg: -0.21 },
  { x: 89.37, y: 26.94, z: 692.03, bankDeg: -0.01 },
  { x: 161.31, y: 26.52, z: 699.24, bankDeg: 0.2 },
  { x: 233.43, y: 26.06, z: 700.73, bankDeg: 3 },
  { x: 301.4, y: 25.57, z: 677.57, bankDeg: 3.11 },
  { x: 354.83, y: 25.06, z: 629.6, bankDeg: 2.97 },
  { x: 385.53, y: 24.53, z: 564.67, bankDeg: 3.38 },
  { x: 389.65, y: 24, z: 492.83, bankDeg: 0.34 },
  { x: 386.93, y: 23.47, z: 420.58, bankDeg: -0.2 },
  { x: 384.33, y: 22.94, z: 348.32, bankDeg: -0.02 },
  { x: 381.94, y: 22.43, z: 276.06, bankDeg: -0.03 },
  { x: 379.87, y: 21.94, z: 203.78, bankDeg: -0.04 },
  { x: 378.18, y: 21.48, z: 131.5, bankDeg: -0.04 },
  { x: 376.95, y: 21.06, z: 59.21, bankDeg: -0.05 },
  { x: 376.21, y: 20.68, z: -13.09, bankDeg: -0.06 },
  { x: 376.01, y: 20.35, z: -85.4, bankDeg: -0.05 },
  { x: 376.35, y: 20.07, z: -157.7, bankDeg: -0.05 },
  { x: 377.21, y: 19.85, z: -230, bankDeg: -0.05 },
  { x: 378.55, y: 19.69, z: -302.29, bankDeg: -0.05 },
  { x: 380.35, y: 19.6, z: -374.57, bankDeg: -0.2 },
  { x: 382.52, y: 19.57, z: -446.85, bankDeg: 0.1 },
  { x: 379.13, y: 19.6, z: -518.74, bankDeg: 3.61 },
  { x: 347.71, y: 19.69, z: -583.2, bankDeg: 3.36 },
  { x: 291.74, y: 19.85, z: -627.99, bankDeg: 3.76 },
  { x: 221.85, y: 20.07, z: -644, bankDeg: 1.89 },
  { x: 149.58, y: 20.35, z: -642.03, bankDeg: -0.03 },
  { x: 77.47, y: 20.68, z: -636.73, bankDeg: 0.2 },
  { x: 5.52, y: 21.06, z: -629.58, bankDeg: -0.02 },
  { x: -66.44, y: 21.48, z: -622.54, bankDeg: -0.63 },
  { x: -138.55, y: 21.94, z: -617.35, bankDeg: 1.42 },
  { x: -208.21, y: 22.43, z: -599.4, bankDeg: 2.81 },
  { x: -267.86, y: 22.94, z: -559.19, bankDeg: 2.54 },
  { x: -310.34, y: 23.47, z: -501.17, bankDeg: 2.86 }
];

const REDWOOD_POINTS: TrackControlPoint[] = [
  { x: -256, y: 18.6, z: 8, bankDeg: 0 },
  { x: -256, y: 18.6, z: 27.71, bankDeg: 0 },
  { x: -256, y: 18.82, z: 43.49, bankDeg: 0 },
  { x: -256, y: 21.17, z: 55.31, bankDeg: 0 },
  { x: -256, y: 21.9, z: 67.14, bankDeg: 0 },
  { x: -256, y: 20.52, z: 82.91, bankDeg: 0 },
  { x: -256, y: 18.6, z: 94.74, bankDeg: 0 },
  { x: -256, y: 18.6, z: 126.29, bankDeg: 0 },
  { x: -252.15, y: 18.95, z: 162.25, bankDeg: 14 },
  { x: -237.65, y: 18.95, z: 182.54, bankDeg: 21.7 },
  { x: -223.52, y: 18.95, z: 191.44, bankDeg: 14.5 },
  { x: -207.34, y: 18.95, z: 195.61, bankDeg: 0.5 },
  { x: -192.43, y: 18.6, z: 198.24, bankDeg: 0 },
  { x: -180.5, y: 20.51, z: 200.34, bankDeg: 0 },
  { x: -168.57, y: 22.79, z: 202.45, bankDeg: 0 },
  { x: -159.62, y: 22.8, z: 204.03, bankDeg: 0 },
  { x: -153.66, y: 22.8, z: 205.08, bankDeg: 0 },
  { x: -141.73, y: 20.79, z: 207.18, bankDeg: 0 },
  { x: -126.81, y: 18.6, z: 209.81, bankDeg: 0 },
  { x: -108.92, y: 18.6, z: 212.97, bankDeg: 0 },
  { x: -90.15, y: 18.6, z: 216.28, bankDeg: 0 },
  { x: -64.46, y: 19.3, z: 228.24, bankDeg: -14.1 },
  { x: -59.74, y: 19.3, z: 243.67, bankDeg: -22.8 },
  { x: -65, y: 19.3, z: 258.93, bankDeg: -22.9 },
  { x: -78.21, y: 19.3, z: 268.18, bankDeg: -14.3 },
  { x: -94.35, y: 19.3, z: 267.9, bankDeg: -0.3 },
  { x: -106.16, y: 18.6, z: 265.82, bankDeg: 0 },
  { x: -115.03, y: 20.62, z: 264.26, bankDeg: 0 },
  { x: -126.84, y: 21.78, z: 262.17, bankDeg: 0 },
  { x: -138.66, y: 18.4, z: 260.09, bankDeg: 0 },
  { x: -150.48, y: 19.02, z: 258, bankDeg: 0 },
  { x: -159.34, y: 22.4, z: 256.44, bankDeg: 0 },
  { x: -168.21, y: 22.88, z: 254.88, bankDeg: 0 },
  { x: -188.89, y: 18.6, z: 251.23, bankDeg: 0 },
  { x: -217.35, y: 20.4, z: 250.49, bankDeg: 20 },
  { x: -234.17, y: 24, z: 276.9, bankDeg: 20 },
  { x: -237.65, y: 26.2, z: 296.59, bankDeg: 6 },
  { x: -255.5, y: 30.47, z: 331.31, bankDeg: -22 },
  { x: -276.3, y: 32.54, z: 331.77, bankDeg: -22 },
  { x: -295.99, y: 34.8, z: 328.29, bankDeg: -6 },
  { x: -334.72, y: 39.07, z: 333.2, bankDeg: 20 },
  { x: -342.26, y: 41.14, z: 352.58, bankDeg: 20 },
  { x: -345.56, y: 42.9, z: 371.29, bankDeg: 6 },
  { x: -346.33, y: 45.1, z: 400.95, bankDeg: 20 },
  { x: -318.96, y: 46.6, z: 417.4, bankDeg: 20 },
  { x: -289.05, y: 47.35, z: 421.61, bankDeg: 0 },
  { x: -279.08, y: 48.4, z: 423.01, bankDeg: 0 },
  { x: -199.31, y: 46.6, z: 434.22, bankDeg: 0 },
  { x: -99.6, y: 46.6, z: 448.23, bankDeg: 0 },
  { x: -39.77, y: 46.6, z: 456.64, bankDeg: 0 },
  { x: -14.4, y: 43.05, z: 454.36, bankDeg: 0 },
  { x: -2.64, y: 35.32, z: 443.77, bankDeg: 0 },
  { x: 2.63, y: 28.88, z: 428.84, bankDeg: 0 },
  { x: 1.86, y: 24.48, z: 406.87, bankDeg: 0 },
  { x: 1.31, y: 19.14, z: 390.88, bankDeg: 0 },
  { x: 0.68, y: 18.8, z: 372.89, bankDeg: 0 },
  { x: 0.43, y: 20.05, z: 365.89, bankDeg: 0 },
  { x: 0.19, y: 18.22, z: 358.89, bankDeg: 0 },
  { x: -0.06, y: 20.05, z: 351.9, bankDeg: 0 },
  { x: -0.3, y: 18.22, z: 344.9, bankDeg: 0 },
  { x: -0.54, y: 20.05, z: 337.9, bankDeg: 0 },
  { x: -0.79, y: 18.22, z: 330.91, bankDeg: 0 },
  { x: -1.03, y: 20.05, z: 323.91, bankDeg: 0 },
  { x: -1.28, y: 18.22, z: 316.91, bankDeg: 0 },
  { x: -1.52, y: 20.05, z: 309.92, bankDeg: 0 },
  { x: -1.77, y: 18.22, z: 302.92, bankDeg: 0 },
  { x: -2.25, y: 18.8, z: 288.93, bankDeg: 0 },
  { x: -3.09, y: 19.58, z: 264.94, bankDeg: 0 },
  { x: -3.58, y: 22.4, z: 250.95, bankDeg: 0 },
  { x: -4.07, y: 22.08, z: 236.95, bankDeg: 0 },
  { x: -5.68, y: 18.8, z: 190.98, bankDeg: 0 },
  { x: -7.77, y: 18.8, z: 131, bankDeg: 0 },
  { x: -32.21, y: 18.7, z: 65.67, bankDeg: 10 },
  { x: -62.97, y: 18.6, z: 66.75, bankDeg: 0 },
  { x: -82.74, y: 18.92, z: 67.44, bankDeg: 0 },
  { x: -98.56, y: 22.39, z: 67.99, bankDeg: 0 },
  { x: -110.43, y: 22.4, z: 68.4, bankDeg: 0 },
  { x: -126.25, y: 19.49, z: 68.96, bankDeg: 0 },
  { x: -161.84, y: 18.6, z: 70.2, bankDeg: 0 },
  { x: -198.93, y: 18.7, z: 50.92, bankDeg: -12 },
  { x: -200.18, y: 18.6, z: 15, bankDeg: -4 },
  { x: -209.51, y: 18.9, z: -25.92, bankDeg: 12.9 },
  { x: -225.25, y: 18.9, z: -33.27, bankDeg: 20.9 },
  { x: -249.24, y: 18.9, z: -24.53, bankDeg: 17.8 },
  { x: -256.59, y: 18.9, z: -8.79, bankDeg: 6.8 }
];

const DEFINITIONS: Record<TrackId, TrackDefinition> = {
  'pacific-canyon': {
    id: 'pacific-canyon',
    name: 'Pacific Coast Canyon',
    subtitle: 'Cliffside Highway',
    location: 'Big Sur, California',
    defaultTimeOfDay: 'golden',
    lengthLabel: '3.48 km',
    difficulty: 'Intermediate',
    description:
      'A golden-hour coastal loop: ocean-cliff straights, canyon S-bends, a hairpin overlook, and a suspension-bridge drop back to the Pacific.',
    accentColor: '#e8a04a',
    previewImage: './art/track-pacific.png',
    roadWidth: 13,
    targetLengthM: 3400,
    bridgeStartU: 0.78,
    bridgeEndU: 0.88,
    points: PACIFIC_POINTS
  },
  'alpenpass-gp': {
    id: 'alpenpass-gp',
    name: 'Alpenpass GP Circuit',
    subtitle: 'Alpine Grand Prix',
    location: 'Stelvio Ridge, Alps',
    defaultTimeOfDay: 'morning',
    lengthLabel: '3.57 km',
    difficulty: 'Expert',
    description:
      'A technical alpine circuit with elevation crests, banked sweepers, double-apex esses, a tight hairpin, and full race-weekend infrastructure.',
    accentColor: '#d64545',
    previewImage: './art/track-alpenpass.png',
    roadWidth: 14.5,
    targetLengthM: 3600,
    points: ALPEN_POINTS
  },
  'neo-tokyo': {
    id: 'neo-tokyo',
    name: 'Neo-Tokyo Midnight Express',
    subtitle: 'Wangan Night Circuit',
    location: 'Wangan Bay, Tokyo',
    defaultTimeOfDay: 'midnight',
    lengthLabel: '3.76 km',
    difficulty: 'Advanced',
    description:
      'An elevated midnight expressway weaving through neon towers, overhead gantries, a sodium-lit tunnel, and rain-slick reflective asphalt.',
    accentColor: '#3de0ff',
    previewImage: './art/track-neotokyo.png',
    roadWidth: 14,
    targetLengthM: 3800,
    tunnelStartU: 0.56,
    tunnelEndU: 0.69,
    points: TOKYO_POINTS
  },
  'redwood-mx': {
    id: 'redwood-mx',
    name: 'Redwood Dirt MX Park',
    subtitle: 'Motocross jumps, whoops & clay switchback berms',
    location: 'Washougal Ridge, Oregon',
    defaultTimeOfDay: 'golden',
    lengthLabel: '1.85 km',
    difficulty: 'MX Dirt',
    description:
      'A compact outdoor motocross national: tabletop and step-up jumps, rhythm doubles, whoops, and high-banked clay switchback berms through a Pacific Northwest redwood bowl.',
    accentColor: '#e07a2c',
    previewImage: './art/track-mx.png',
    roadWidth: 12.5,
    targetLengthM: 1850,
    points: REDWOOD_POINTS
  },
  'ca-84': {
    id: 'ca-84',
    name: 'CA-84: Palo Alto → Ocean',
    subtitle: 'Real OSM + USGS Elevation · 28.5 mi',
    location: 'Santa Cruz Mtns, California',
    defaultTimeOfDay: 'golden',
    lengthLabel: '45.8 km',
    difficulty: 'Real World',
    description:
      "Real GPS centerline and USGS mountain elevation of California State Route 84 from Palo Alto through Woodside, Skyline Blvd (Alice's), and La Honda redwoods to Highway 1 at the Pacific Ocean. Supports live Google 3D Tiles.",
    accentColor: '#2ebd85',
    previewImage: './art/track-ca84.jpg',
    roadWidth: 10.5,
    targetLengthM: CA84_REAL_DATA.totalMeters,
    isPointToPoint: true,
    points: CA84_REAL_DATA.enuPoints.map(([x, y, z]) => ({ x, y, z, bankDeg: 0 }))
  }
};

export const TRACK_CATALOG: TrackCatalogEntry[] = (
  ['pacific-canyon', 'alpenpass-gp', 'neo-tokyo', 'redwood-mx', 'ca-84'] as TrackId[]
).map((id) => {
  const d = DEFINITIONS[id];
  return {
    id: d.id,
    name: d.name,
    subtitle: d.subtitle,
    location: d.location,
    defaultTimeOfDay: d.defaultTimeOfDay,
    lengthLabel: d.lengthLabel,
    difficulty: d.difficulty,
    description: d.description,
    accentColor: d.accentColor,
    previewImage: d.previewImage
  };
});

export function getTrackDefinition(id: TrackId): TrackDefinition {
  const def = DEFINITIONS[id];
  if (!def) {
    throw new Error(`Unknown track id: ${id}`);
  }
  return def;
}
