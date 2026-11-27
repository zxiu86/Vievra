import type { NoveraExtension } from '../ExtensionAPI';
import { atmosphereLightingExtension } from './atmosphereLightingExtension';
import { roadsMobilityExtension } from './roadsMobilityExtension';
import { terrainSurfacesExtension } from './terrainSurfacesExtension';
import { urbanArchitectureExtension } from './urbanArchitectureExtension';
import { vegetationPropsExtension } from './vegetationPropsExtension';

export const BUILTIN_EXTENSIONS: NoveraExtension[] = [
  terrainSurfacesExtension,
  urbanArchitectureExtension,
  roadsMobilityExtension,
  vegetationPropsExtension,
  atmosphereLightingExtension,
];
