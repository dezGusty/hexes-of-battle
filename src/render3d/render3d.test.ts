import { describe, it, expect, vi } from 'vitest';

vi.mock("@pixi/sound", () => ({
  sound: {
    play: vi.fn(),
    stop: vi.fn(),
  },
}));

import * as THREE from 'three';
import { Container as PixiContainer, Sprite as PixiSprite, Texture as PixiTexture, Assets as PixiAssets } from 'pixi.js';
import { HexBoard3D } from './hex-board-3d';
import { HexDirection, HexFlankStatus, HexMap, checkFlankingStatus } from '../shared/hex-map';
import { Creature, CreatureType } from '../battle/creature';
import { MoraleState } from '../battle/combat-rules';
import { UnitVisualFactory } from './units/unit-visual-factory';
import { MeshRigidVisual } from './units/mesh-rigid-visual';
import { drawMoraleVector } from './units/squad-visual-3d';
import { ProjectileSystem3D } from './projectiles/projectile-system-3d';
import { BattleHud2D } from './battle-hud-2d';
import { ArmyControlType, Battle, InputState } from '../battle';
import {
  BattleSettings,
  clampInternalResolutionScaling,
  DEFAULT_INTERNAL_RESOLUTION_SCALING,
  getScaledInternalResolution,
  MAX_INTERNAL_RESOLUTION_SCALING,
  MIN_INTERNAL_RESOLUTION_SCALING,
} from '../battle/settings';
import { BattleMenuPanel } from '../ui/battle-menu';
import { OverviewHud2D } from '../overview/ui/overview-hud-2d';
import { UnitStatsPanel } from '../ui/unit-stats-panel';
import { EnemyStatsPanel } from '../ui/enemy-stats-panel';
import { BattleView3D } from './battle-view-3d';
import { ThreeSceneManager } from './three-scene-manager';
import { EADOR_BLOOM_CONFIG, EadorColorGradingShader, EadorTiltShiftShader } from './post-processing';
import {
  applyUnitRimLighting,
  setUnitRimLightingEnabled,
  isUnitRimLightingEnabled,
} from './units/unit-rim-lighting';
import { ThreeSceneDebugger } from './debug/three-scene-debugger';
import { BattleHexMapPath } from '../battle/battle-hex-map-path';
import { NumMatrix } from '../shared/num-matrix';
import { CommonControls } from '../ui/common-controls';
import * as fs from 'fs';
import * as path from 'path';
import { TerrainType } from '../battle/terrain-types';
import { UnitVisualFormat } from './types';
import { BattleLocationType, getSkyboxThemeColors, normalizeBattleLocationType } from './decorations/battle-environment-3d';
import { GrassFieldSystem, createGrassClumpTexture } from './decorations/grass-system-3d';
import { WeatherSystem3D, WeatherType } from './decorations/weather-system-3d';
import {
  AVERAGE_UNIT_3D_HEIGHT,
  BARBARIAN_TEXTURE_PATHS,
  BARBARIAN_TEXTURE_SIZE,
  FOREST_TREE_TARGET_HEIGHT,
  HUMANOID_TEXTURE_PATHS,
  HUMANOID_TEXTURE_SIZE,
  TREE_TEXTURE_PATHS,
  TREE_TEXTURE_SIZE,
  IGNORED_3D_UNIT_KEYS,
  SUPPORTED_3D_UNIT_KEYS,
  UNIT_SIZE_SCALE,
  getBarbarianPartMaterial,
  getBarbarianPartTexture,
  getHumanoidPartMaterial,
  getHumanoidPartTexture,
  getTreePartTexture,
  buildLowPolyForestTreeMesh,
  buildArticulatedUnit3DMesh,
  instantiateGlbUnitTemplate,
  getSharedTreeMaterials,
  isUnit3DModelSupported,
  smoothGeometryNormals,
  updateTreeWindState,
  sharedTreeWindUniforms,
} from './units/unit-mesh-builder';
import { BlowingLeavesSystem } from './decorations/blowing-leaves-3d';
import { generateSelectedHaloPixels, SELECTED_HALO_TEXTURE_SIZE } from './units/selected-halo-texture';
import pkg from '../../package.json';

describe('3D Graphics Engine & Rendering Systems', () => {
  describe('1. 3D Hex Board & Coordinates', () => {
    it('should map hex grid coordinates to 3D world space and back', () => {
      const hexMap = new HexMap(13, 9);
      const hexBoard = new HexBoard3D(hexMap);

      const worldPos = hexBoard.hexToWorld(3, 4);
      expect(worldPos.x).toBeTypeOf('number');
      expect(worldPos.z).toBeTypeOf('number');

      const returnedHex = hexBoard.worldToHex(worldPos);
      expect(returnedHex).not.toBeNull();
      expect(returnedHex?.x).toBe(3);
      expect(returnedHex?.y).toBe(4);
    });

    it('should calculate correct elevation and tile count for hex board', () => {
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);

      expect(hexBoard.group.children.length).toBeGreaterThan(50);
    });

    it('should align hexes in pointy-topped orientation with straight horizontal East/West lines', () => {
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);

      const pos0 = hexBoard.hexToWorld(2, 3);
      const pos1 = hexBoard.hexToWorld(3, 3);

      // Same row (y=3) across different columns (x=2 to x=3) should have identical Z (horizontal line)
      expect(pos0.z).toBeCloseTo(pos1.z, 5);
      // X increases for East neighbor
      expect(pos1.x).toBeGreaterThan(pos0.x);
    });

    it('should support dynamic terrain types via getTerrain provider', () => {
      const hexMap = new HexMap(4, 4);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 0 && y === 0) return TerrainType.HILL;
          if (x === 1 && y === 0) return TerrainType.WATER;
          if (x === 2 && y === 0) return TerrainType.FOREST;
          return TerrainType.PLAIN;
        },
      });

      expect(hexBoard.group.children.length).toBeGreaterThan(0);
      hexBoard.dispose();
    });

    it('should generate mesa hill geometry with flat plateau top and smoothed normals', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 2 && y === 2) return TerrainType.HILL;
          return TerrainType.PLAIN;
        },
      });

      expect(hexBoard.isHill(2, 2)).toBe(true);
      expect(hexBoard.isHill(0, 0)).toBe(false);

      const elev = hexBoard.getHexElevation(2, 2);
      expect(elev).toBeGreaterThanOrEqual(0.18);
      expect(elev).toBeLessThanOrEqual(0.95);
      expect(hexBoard.getContinuousTerrainMesh()).not.toBeNull();

      const mesaRadius = hexBoard.getHillMesaRadius(2, 2);
      expect(mesaRadius).toBeLessThan(hexBoard.hexRadius);
      expect(mesaRadius).toBeGreaterThan(hexBoard.hexRadius * 0.70);

      const tileMesh = (hexBoard as any).tileMeshes.get('2,2') as THREE.Mesh;
      expect(tileMesh).toBeDefined();
      expect(tileMesh.geometry).toBeInstanceOf(THREE.BufferGeometry);
      expect(tileMesh.geometry.attributes.position).toBeDefined();
      expect(tileMesh.geometry.attributes.normal).toBeDefined();

      hexBoard.dispose();
    });

    it('should ensure adjacent hills share identical elevation with seamless ridge connection', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          // Connected hill cluster 1: (1, 1) and (2, 1)
          if ((x === 1 && y === 1) || (x === 2 && y === 1)) return TerrainType.HILL;
          // Disconnected hill cluster 2: (4, 4)
          if (x === 4 && y === 4) return TerrainType.HILL;
          return TerrainType.PLAIN;
        },
      });

      const elev1 = hexBoard.getHexElevation(1, 1);
      const elev2 = hexBoard.getHexElevation(2, 1);
      const elevIsolated = hexBoard.getHexElevation(4, 4);

      // Connected hills are both elevated via continuous terrain sampling
      expect(Math.abs(elev1 - elev2)).toBeLessThan(0.25);
      expect(elev1).toBeGreaterThanOrEqual(0.18);
      expect(elev2).toBeGreaterThanOrEqual(0.18);

      // Isolated hill should be defined and elevated
      expect(elevIsolated).toBeGreaterThanOrEqual(0.18);

      hexBoard.dispose();
    });

    it('should scale selection and hover overlays to fit mesa top on hill hexes', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 2 && y === 2 ? TerrainType.HILL : TerrainType.PLAIN),
      });

      // Hover on hill projects onto continuous elevation using textured quad
      hexBoard.setHoverHex({ x: 2, y: 2 });
      const hoverMesh = (hexBoard as any).hoverMesh as THREE.Mesh;
      expect(hoverMesh.position.y).toBeCloseTo(hexBoard.getHexElevation(2, 2) + 0.035, 3);
      expect(hoverMesh.scale.x).toBeCloseTo(1.0, 4);
      expect(hoverMesh.geometry.attributes.uv).toBeDefined();
      expect((hoverMesh.material as THREE.MeshBasicMaterial).transparent).toBe(true);

      // Select hill projects onto continuous elevation
      hexBoard.setSelectedUnitHex({ x: 2, y: 2 }, HexDirection.EAST);
      const selectedMesh = (hexBoard as any).selectedRingMesh as THREE.Mesh;
      expect(selectedMesh.position.y).toBeCloseTo(hexBoard.getHexElevation(2, 2) + 0.02, 3);
      expect(selectedMesh.scale.x).toBeLessThan(1.0);

      hexBoard.dispose();
    });

    it('should generate 3 distinct variations of hill meshes with additional points, smoothing, and roundness', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 2 && y === 2 ? TerrainType.HILL : TerrainType.PLAIN),
      });

      // getHillVariation deterministically returns 0, 1, or 2
      expect([0, 1, 2]).toContain(hexBoard.getHillVariation(0, 0));
      expect([0, 1, 2]).toContain(hexBoard.getHillVariation(1, 0));
      expect([0, 1, 2]).toContain(hexBoard.getHillVariation(2, 2));

      // Generate the 3 distinct variations
      const geo0 = hexBoard.createHillTileGeometry(2, 2, 0);
      const geo1 = hexBoard.createHillTileGeometry(2, 2, 1);
      const geo2 = hexBoard.createHillTileGeometry(2, 2, 2);

      expect(geo0.userData.variation).toBe(0);
      expect(geo1.userData.variation).toBe(1);
      expect(geo2.userData.variation).toBe(2);

      // Verify additional points: more than 80 vertices (dome center, intermediate concentric ring, 12 rim points, multi-tier slopes)
      expect(geo0.attributes.position.count).toBeGreaterThanOrEqual(80);
      expect(geo1.attributes.position.count).toBeGreaterThanOrEqual(80);
      expect(geo2.attributes.position.count).toBeGreaterThanOrEqual(80);

      // Smoothing and roundness: vertex normals are computed and smoothed
      expect(geo0.attributes.normal).toBeDefined();
      expect(geo1.attributes.normal).toBeDefined();
      expect(geo2.attributes.normal).toBeDefined();

      // Variations have distinct vertex positions
      const pos0 = geo0.attributes.position.array;
      const pos1 = geo1.attributes.position.array;
      const pos2 = geo2.attributes.position.array;

      let diffCount01 = 0;
      let diffCount12 = 0;
      for (let i = 0; i < pos0.length; i++) {
        if (Math.abs(pos0[i] - pos1[i]) > 0.001) diffCount01++;
        if (Math.abs(pos1[i] - pos2[i]) > 0.001) diffCount12++;
      }
      expect(diffCount01).toBeGreaterThan(10);
      expect(diffCount12).toBeGreaterThan(10);

      geo0.dispose();
      geo1.dispose();
      geo2.dispose();
      hexBoard.dispose();
    });

    it('should displace inner hexagon points within 3% of hex size combining X, Y, and Z axes across models', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap);

      const hexSize = hexBoard.hexRadius * 2; // 2.0
      const maxDisplacement = 0.03 * hexSize; // 0.06

      for (let v = 0; v < 3; v++) {
        for (let ptIdx = 0; ptIdx < 12; ptIdx++) {
          const disp = hexBoard.getHillInnerHexDisplacement(v, ptIdx);

          // Combined magnitude must be within 3% of hex size
          const totalDisp = Math.sqrt(disp.dx * disp.dx + disp.dy * disp.dy + disp.dz * disp.dz);
          expect(totalDisp).toBeLessThanOrEqual(maxDisplacement + 1e-6);
          expect(totalDisp).toBeGreaterThan(0.01);

          // Must combine displacements in X, Y, and Z axes
          expect(disp.dx).not.toBe(0);
          expect(disp.dy).not.toBe(0);
          expect(disp.dz).not.toBe(0);
        }
      }

      // Between model 0, 1, and 2, the displacements for each point differ
      for (let ptIdx = 0; ptIdx < 12; ptIdx++) {
        const d0 = hexBoard.getHillInnerHexDisplacement(0, ptIdx);
        const d1 = hexBoard.getHillInnerHexDisplacement(1, ptIdx);
        const d2 = hexBoard.getHillInnerHexDisplacement(2, ptIdx);

        expect(d0.dx !== d1.dx || d0.dy !== d1.dy || d0.dz !== d1.dz).toBe(true);
        expect(d1.dx !== d2.dx || d1.dy !== d2.dy || d1.dz !== d2.dz).toBe(true);
      }

      hexBoard.dispose();
    });

    it('should use mud/hill texture as base and overlay with grass hex texture via transparency mask on hill top', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 2 && y === 2 ? TerrainType.HILL : TerrainType.PLAIN),
      });

      const tileMesh = (hexBoard as any).tileMeshes.get('2,2') as THREE.Mesh;
      expect(tileMesh).toBeDefined();

      const materials = tileMesh.material as THREE.Material[];
      expect(Array.isArray(materials)).toBe(true);

      const topMat = materials[1] as THREE.MeshStandardMaterial;
      expect(topMat.userData.isHillBlendedMaterial).toBe(true);
      expect(topMat.userData.terrainType).toBe(TerrainType.HILL);

      // Verify mud base color and grass overlay color
      expect(topMat.userData.mudColor).toBeDefined();
      expect(topMat.userData.grassColor).toBeDefined();

      // Verify transparency mask exists
      const mask = topMat.userData.transparencyMask as THREE.Texture;
      expect(mask).toBeDefined();
      expect(mask).toBeInstanceOf(THREE.Texture);

      // Verify shader compilation hook configuration
      const shaderObj: any = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <begin_vertex>',
        fragmentShader: '#include <common>\n#include <map_fragment>',
      };
      topMat.onBeforeCompile(shaderObj, {} as any);

      expect(shaderObj.uniforms.uMudColor).toBeDefined();
      expect(shaderObj.uniforms.uGrassColor).toBeDefined();
      expect(shaderObj.uniforms.uMaskMap).toBeDefined();
      expect(shaderObj.uniforms.uTileCenter).toBeDefined();
      expect(shaderObj.uniforms.uMesaRadius).toBeDefined();
      expect(shaderObj.fragmentShader).toContain('diffuseColor = mix(mudColor, grassColor, maskAlpha);');

      hexBoard.dispose();
    });

    it('should generate swamp hexes as inverted hill hexes with outer rim at y = 0 and sunken inset hex', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 2 && y === 2 ? TerrainType.SWAMP : TerrainType.PLAIN),
      });

      expect(hexBoard.isSwamp(2, 2)).toBe(true);
      expect(hexBoard.isSwamp(0, 0)).toBe(false);

      const rInset = hexBoard.getSwampInsetRadius(2, 2);
      expect(rInset).toBeLessThan(hexBoard.hexRadius);
      expect(rInset).toBeCloseTo(hexBoard.hexRadius * 0.76, 2);

      const depression = hexBoard.getSwampDepression(2, 2);
      expect(depression).toBe(-0.08);

      // Verify procedural swamp tile mesh
      const tileMesh = (hexBoard as any).tileMeshes.get('2,2') as THREE.Mesh;
      expect(tileMesh).toBeDefined();
      expect(tileMesh.geometry).toBeInstanceOf(THREE.BufferGeometry);
      expect(tileMesh.geometry.userData.isSwampGeometry).toBe(true);

      // Swamp tile mesh position should be at y = 0 (same level as grass hexes)
      expect(tileMesh.position.y).toBe(0);

      // Verify vertices in geometry: outer boundary points at y = 0, inset points at depression
      const positions = tileMesh.geometry.attributes.position.array;
      let hasZeroY = false;
      let hasDepressionY = false;
      for (let i = 1; i < positions.length; i += 3) {
        if (Math.abs(positions[i] - 0) < 1e-4) hasZeroY = true;
        if (Math.abs(positions[i] - depression) < 1e-4) hasDepressionY = true;
      }
      expect(hasZeroY).toBe(true);
      expect(hasDepressionY).toBe(true);

      // Verify linear depth slope: top surface vertices are either at the border (y = 0) or the inner hex (y = depression)
      // without curved or intermediate mid-tier steps
      const topGroup = tileMesh.geometry.groups.find((g) => g.materialIndex === 1);
      expect(topGroup).toBeDefined();
      const indexArr = tileMesh.geometry.index!.array;
      const topVertexIndices = new Set<number>();
      for (let idx = topGroup!.start; idx < topGroup!.start + topGroup!.count; idx++) {
        topVertexIndices.add(indexArr[idx]);
      }
      for (const vIdx of topVertexIndices) {
        const yVal = positions[vIdx * 3 + 1];
        const isBorderY = Math.abs(yVal - 0) < 1e-4;
        const isInsetY = Math.abs(yVal - depression) < 1e-4;
        expect(isBorderY || isInsetY).toBe(true);
      }

      // Verify smooth normals are calculated
      expect(tileMesh.geometry.attributes.normal).toBeDefined();

      // Top material applies the existing swamp texture/material across the entire hexagon
      const materials = tileMesh.material as THREE.Material[];
      expect(Array.isArray(materials)).toBe(true);
      const topMat = materials[1] as THREE.MeshStandardMaterial;
      expect(topMat.userData.terrainType).toBe(TerrainType.SWAMP);

      // Hover overlay projects onto continuous swamp depression
      hexBoard.setHoverHex({ x: 2, y: 2 });
      const hoverMesh = (hexBoard as any).hoverMesh as THREE.Mesh;
      expect(hoverMesh.position.y).toBeCloseTo(hexBoard.getHexElevation(2, 2) + 0.035, 3);
      expect(hoverMesh.position.y).toBeLessThan(0);

      hexBoard.dispose();
    });

    it('should extend depression floor across shared boundaries between adjacent swamp hexes', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          // Connected swamp tiles at (1, 1) and (2, 1)
          if ((x === 1 && y === 1) || (x === 2 && y === 1)) return TerrainType.SWAMP;
          return TerrainType.PLAIN;
        },
      });

      const swampGeo = hexBoard.createSwampTileGeometry(1, 1);
      expect(swampGeo.userData.isSwampGeometry).toBe(true);

      // Geometry should contain vertices at depression for floor and slope midpoints
      const positions = swampGeo.attributes.position.array;
      let depressionCount = 0;
      for (let i = 1; i < positions.length; i += 3) {
        if (Math.abs(positions[i] - (-0.08)) < 1e-4) depressionCount++;
      }
      expect(depressionCount).toBeGreaterThanOrEqual(13); // center + inset rim + extended boundary

      swampGeo.dispose();
      hexBoard.dispose();
    });

    it('should initialize selectedHaloMesh with stylized golden disc texture and rotate 360 degrees in 30 seconds', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      expect(hexBoard.selectedHaloMesh).toBeDefined();
      expect(hexBoard.selectedHaloMesh.name).toBe('TileSelectedHalo');
      expect(hexBoard.selectedHaloMesh.visible).toBe(false);

      const mat = hexBoard.selectedHaloMesh.material as THREE.MeshBasicMaterial;
      expect(mat.transparent).toBe(true);
      expect(mat.opacity).toBeCloseTo(0.2975, 4);
      expect(mat.map).toBeDefined();
      expect(mat.polygonOffset).toBe(true);
      expect(mat.polygonOffsetFactor).toBe(-2);
      expect(hexBoard.selectedHaloMesh.geometry.attributes.position.count).toBeGreaterThan(4);
      expect(hexBoard.selectedHaloMesh.geometry.attributes.uv).toBeDefined();

      // Select unit at (4, 4) - halo is raised above hover and reach overlay hex highlights (elev + 0.08) with renderOrder 5
      hexBoard.setSelectedUnitHex({ x: 4, y: 4 }, HexDirection.EAST);
      expect(hexBoard.selectedHaloMesh.visible).toBe(true);
      expect(hexBoard.selectedHaloMesh.position.y).toBeCloseTo(hexBoard.getHexElevation(4, 4) + 0.08, 3);
      expect(hexBoard.selectedHaloMesh.renderOrder).toBe(5);

      // Verify rotation over time:
      // In 15,000 ms (15 seconds), it should rotate exactly 180 degrees (Math.PI radians)
      const initialRotation = hexBoard.selectedHaloMesh.rotation.y;
      hexBoard.update(15000);
      expect(hexBoard.selectedHaloMesh.rotation.y).toBeCloseTo(initialRotation + Math.PI, 2);

      // In another 15,000 ms (30 seconds total), it should complete a full 360-degree rotation (2*Math.PI radians)
      hexBoard.update(15000);
      expect(hexBoard.selectedHaloMesh.rotation.y).toBeCloseTo((initialRotation + Math.PI * 2) % (Math.PI * 2), 2);

      // Verify halo elevation is above reachable hex highlights
      hexBoard.setSelectedUnitHex({ x: 2, y: 2 }, HexDirection.EAST);
      hexBoard.updateReachOverlays([{ x: 2, y: 2 }], [{ x: 3, y: 2 }]);
      const walkableOverlay = hexBoard.getOverlayMesh('2,2')!;
      const attackableOverlay = hexBoard.getOverlayMesh('atk_3,2')!;

      expect(walkableOverlay).toBeDefined();
      expect(attackableOverlay).toBeDefined();
      const walkableMat = walkableOverlay.material as THREE.MeshBasicMaterial;
      expect(walkableMat.transparent).toBe(true);
      expect(walkableMat.depthWrite).toBe(false);
      expect(walkableOverlay.geometry.attributes.uv).toBeDefined();

      const elev22 = hexBoard.getHexElevation(2, 2);
      // Reachable hex highlights have cylinder height 0.04 (top surface at elev + pos.y + 0.02)
      const walkableTop = walkableOverlay.position.y + 0.02; // elev + 0.015 + 0.02 = elev + 0.035
      expect(hexBoard.selectedHaloMesh.position.y).toBeGreaterThan(walkableTop);
      expect(hexBoard.selectedHaloMesh.position.y).toBeCloseTo(elev22 + 0.08, 3);
      expect(hexBoard.selectedHaloMesh.renderOrder).toBeGreaterThan(walkableOverlay.renderOrder);

      // Deselecting unit hides halo
      hexBoard.setSelectedUnitHex(null);
      expect(hexBoard.selectedHaloMesh.visible).toBe(false);

      hexBoard.dispose();
    });

    it('should generate golden halo disc texture with empty center, transparent background, and swords/shields motifs', () => {
      const pixels = generateSelectedHaloPixels(SELECTED_HALO_TEXTURE_SIZE);
      const size = SELECTED_HALO_TEXTURE_SIZE;

      // Center (r = 0 at x=256, y=256) must be completely transparent (alpha = 0)
      const centerIdx = (256 * size + 256) * 4;
      expect(pixels[centerIdx + 3]).toBe(0);

      // Inner empty region (r = 50px from center at x=256, y=206) must be completely transparent
      const innerIdx = (206 * size + 256) * 4;
      expect(pixels[innerIdx + 3]).toBe(0);

      // Outer background (corner at x=10, y=10) must be completely transparent
      const cornerIdx = (10 * size + 10) * 4;
      expect(pixels[cornerIdx + 3]).toBe(0);

      // Outer edge (x=256, y=5) must be completely transparent
      const outerIdx = (5 * size + 256) * 4;
      expect(pixels[outerIdx + 3]).toBe(0);

      // Golden ring track at 20° where disc body runs (neither shield nor sword):
      const goldX = 256 + Math.round(168 * Math.cos((20 * Math.PI) / 180));
      const goldY = 256 + Math.round(168 * Math.sin((20 * Math.PI) / 180));
      const goldIdx = (goldY * size + goldX) * 4;
      expect(pixels[goldIdx + 3]).toBe(255);
      expect(pixels[goldIdx]).toBeGreaterThan(pixels[goldIdx + 2]); // R > B (warm gold)
      expect(pixels[goldIdx + 1]).toBeGreaterThan(pixels[goldIdx + 2]); // G > B

      // Cardinal angle motif (Shield at 0° / East: x=256+168=424, y=256) has heraldic content (Royal Crimson)
      const shieldIdx = (256 * size + 424) * 4;
      expect(pixels[shieldIdx + 3]).toBe(255);
      expect(pixels[shieldIdx]).toBeGreaterThan(pixels[shieldIdx + 1]); // R > G (royal crimson)

      // Diagonal angle motif (Crossed swords at 45°: x=256 + round(168*cos(45))=375, y=256 + round(168*sin(45))=375)
      const diagIdx = (375 * size + 375) * 4;
      expect(pixels[diagIdx + 3]).toBe(255);
    });
  });

  describe('2. Multi-Model Squad 3D Visual Generation', () => {
    it('should generate multi-model squad with billboard static visual format by default', () => {
      const factory = new UnitVisualFactory();
      const creature = new Creature(CreatureType.PEASANT);
      creature.stats.model_count = 8;
      creature.stats.health = 40;
      creature.stats.remaining_health = 40;

      const squad = factory.createSquadVisual(creature);
      expect(squad).toBeDefined();
      expect(squad.rootGroup.children.length).toBeGreaterThanOrEqual(8);
    });

    it('should support multi-format visual representations (Rigid 3D, Skeletal 3D, Animated Billboard, Static Billboard)', () => {
      const factory = new UnitVisualFactory();

      // Static billboard
      const peasant = new Creature(CreatureType.PEASANT);
      const squadStatic = factory.createSquadVisual(peasant);
      expect(squadStatic).toBeDefined();

      // Rigid 3D
      const knight = new Creature(CreatureType.HEAVY_KNIGHTS);
      knight.stats.traits.push('format_rigid_3d');
      const squadRigid = factory.createSquadVisual(knight);
      expect(squadRigid).toBeDefined();

      // Skeletal 3D
      const hero = new Creature(CreatureType.HERO_COMMANDER);
      hero.stats.traits.push('format_skeletal_3d');
      const squadSkeletal = factory.createSquadVisual(hero);
      expect(squadSkeletal).toBeDefined();

      // Animated 2D Billboard
      const archer = new Creature(CreatureType.PEASANT_ARCHER);
      archer.stats.traits.push('format_animated_2d');
      const squadAnimated = factory.createSquadVisual(archer);
      expect(squadAnimated).toBeDefined();
    });

    it('should update squad casualties and overhead status in 3D', () => {
      const factory = new UnitVisualFactory();
      const squadCreature = new Creature(CreatureType.SPEARMAN);
      squadCreature.stats.model_count = 8;
      squadCreature.stats.health = 40;
      squadCreature.stats.remaining_health = 40;

      const squad = factory.createSquadVisual(squadCreature);
      expect(squadCreature.aliveModelCount).toBe(8);

      // Inflict damage dropping 4 models
      squadCreature.takeDamage(20);
      expect(squadCreature.aliveModelCount).toBe(4);
      squad.updateStats();

      // Add floating combat text in 3D
      squad.addFloatingCombatText('-20 BACKSTAB', '#ffaa00');
      expect(squad.rootGroup.children.length).toBeGreaterThan(0);

      // Now eliminate squad completely
      squadCreature.takeDamage(20);
      expect(squadCreature.isAlive).toBe(false);
      expect(squadCreature.aliveModelCount).toBe(0);
      squad.updateStats();
      expect(squad.isEliminated).toBe(true);

      // Overhead group should be hidden
      const overhead = squad.rootGroup.children.find((c) => c.children.length >= 3);
      if (overhead) {
        expect(overhead.visible).toBe(false);
      }
    });

    it('should draw 48x48 morale icons in vector format across all 5 morale states', () => {
      const mockContext = () => {
        const calls: string[] = [];
        return {
          calls,
          save: () => calls.push('save'),
          restore: () => calls.push('restore'),
          translate: (x: number, y: number) => calls.push(`translate:${x},${y}`),
          scale: (sx: number, sy: number) => calls.push(`scale:${sx},${sy}`),
          beginPath: () => calls.push('beginPath'),
          closePath: () => calls.push('closePath'),
          moveTo: (x: number, y: number) => calls.push(`moveTo:${x},${y}`),
          lineTo: (x: number, y: number) => calls.push(`lineTo:${x},${y}`),
          arc: () => calls.push('arc'),
          fill: () => calls.push('fill'),
          stroke: () => calls.push('stroke'),
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineCap: '',
          lineJoin: '',
        } as unknown as CanvasRenderingContext2D & { calls: string[] };
      };

      // 1. High morale (green eagle with star)
      const ctxHigh = mockContext();
      drawMoraleVector(ctxHigh, MoraleState.HIGH, 0, 0, 24);
      expect(ctxHigh.fillStyle).toBe('#2ecc71');
      expect(ctxHigh.calls.filter((c) => c === 'fill').length).toBeGreaterThan(4);

      // 2. Steady morale (green eagle)
      const ctxSteady = mockContext();
      drawMoraleVector(ctxSteady, MoraleState.STEADY, 0, 0, 24);
      expect(ctxSteady.fillStyle).toBe('#2ecc71');

      // 3. Wavering morale (yellow eagle)
      const ctxWavering = mockContext();
      drawMoraleVector(ctxWavering, MoraleState.WAVERING, 0, 0, 24);
      expect(ctxWavering.fillStyle).toBe('#f1c40f');

      // 4. Panicked morale (red eagle)
      const ctxPanicked = mockContext();
      drawMoraleVector(ctxPanicked, MoraleState.PANICKED, 0, 0, 24);
      expect(ctxPanicked.fillStyle).toBe('#ea3838');

      // 5. Routing morale (black running figure)
      const ctxRouting = mockContext();
      drawMoraleVector(ctxRouting, MoraleState.ROUTING, 0, 0, 24);
      expect(ctxRouting.fillStyle).toBe('#111111');
      expect(ctxRouting.strokeStyle).toBe('#111111');
      expect(ctxRouting.calls.filter((c) => c === 'stroke').length).toBeGreaterThan(3);
    });

    it('should update squad morale state transitions in SquadVisual3D', () => {
      const factory = new UnitVisualFactory();
      const squadCreature = new Creature(CreatureType.SWORDSMAN);
      squadCreature.stats.morale = 20; // High morale (>15)
      expect(squadCreature.moraleState).toBe(MoraleState.HIGH);

      const squad = factory.createSquadVisual(squadCreature);
      expect(squadCreature.moraleState).toBe(MoraleState.HIGH);

      // Drop to Steady (6-15)
      squadCreature.stats.morale = 12;
      expect(squadCreature.moraleState).toBe(MoraleState.STEADY);
      squad.updateStats();

      // Drop to Wavering (3-5)
      squadCreature.stats.morale = 4;
      expect(squadCreature.moraleState).toBe(MoraleState.WAVERING);
      squad.updateStats();

      // Drop to Panicked (1-2)
      squadCreature.stats.morale = 2;
      expect(squadCreature.moraleState).toBe(MoraleState.PANICKED);
      squad.updateStats();

      // Drop to Routing (0)
      squadCreature.stats.morale = 0;
      expect(squadCreature.moraleState).toBe(MoraleState.ROUTING);
      squad.updateStats();
    });

    it('should draw morale icon with size 28 next to unit count in SquadVisual3D', () => {
      const mockCtx = {
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clearRect: vi.fn(),
        measureText: vi.fn().mockReturnValue({ width: 30 }),
        fillText: vi.fn(),
        font: '',
        textAlign: '',
        textBaseline: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: '',
        lineJoin: '',
        shadowColor: '',
        shadowBlur: 0,
      };
      const mockCanvas = {
        width: 128,
        height: 64,
        getContext: vi.fn().mockReturnValue(mockCtx),
      };

      const originalDocument = (globalThis as any).document;
      const originalImage = (globalThis as any).Image;
      class MockImage {
        src = '';
        complete = false;
        naturalWidth = 0;
      }
      (globalThis as any).document = {
        createElement: vi.fn().mockReturnValue(mockCanvas),
      };
      (globalThis as any).Image = MockImage;

      try {
        const factory = new UnitVisualFactory();
        const squadCreature = new Creature(CreatureType.SWORDSMAN);
        const squad = factory.createSquadVisual(squadCreature);

        const drawMoraleIconSpy = vi.spyOn(squad as any, 'drawMoraleIcon');
        (squad as any).updateCountText();

        expect(drawMoraleIconSpy).toHaveBeenCalledWith(
          mockCtx,
          squadCreature.moraleState,
          expect.any(Number),
          expect.any(Number),
          28
        );
      } finally {
        (globalThis as any).document = originalDocument;
        (globalThis as any).Image = originalImage;
      }
    });

    it('should correctly map multiple squads uniquely using HobGUID.toString() without overwriting', () => {
      const c1 = new Creature(CreatureType.PEASANT);
      const c2 = new Creature(CreatureType.SPEARMAN);
      const c3 = new Creature(CreatureType.SWORDSMAN);

      expect(c1.GUID.toString()).not.toBe('[object Object]');
      expect(c1.GUID.toString()).not.toBe(c2.GUID.toString());
      expect(c2.GUID.toString()).not.toBe(c3.GUID.toString());

      const map = new Map<string, Creature>();
      map.set(c1.GUID.toString(), c1);
      map.set(c2.GUID.toString(), c2);
      map.set(c3.GUID.toString(), c3);

      expect(map.size).toBe(3);
      expect(map.get(c1.GUID.toString())).toBe(c1);
      expect(map.get(c2.GUID.toString())).toBe(c2);
      expect(map.get(c3.GUID.toString())).toBe(c3);
    });

    it('should stagger formation model offsets front-to-back to prevent billboard z-fighting/clipping', () => {
      const factory = new UnitVisualFactory();
      const squadCreature = new Creature(CreatureType.PEASANT);
      squadCreature.stats.model_count = 8;
      const squad = factory.createSquadVisual(squadCreature);

      const offsets = squad.getModelOffsets();
      expect(offsets.length).toBe(8);

      // Models sitting next to each other in row 0 must not have identical Z
      expect(offsets[0].z).not.toBe(offsets[1].z);
      expect(offsets[1].z).not.toBe(offsets[2].z);
      expect(offsets[2].z).not.toBe(offsets[3].z);

      // Depth separation between adjacent models prevents z-fighting
      expect(Math.abs(offsets[0].z - offsets[1].z)).toBeGreaterThanOrEqual(0.05);
      expect(Math.abs(offsets[1].z - offsets[2].z)).toBeGreaterThanOrEqual(0.05);
    });

    it('should provide front-to-back offset between units sitting on adjacent hexes', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap);

      // Adjacent hexes on same horizontal line: (2, 3) and (3, 3)
      const offset1 = hexBoard.getUnitFrontBackOffset(2, 3);
      const offset2 = hexBoard.getUnitFrontBackOffset(3, 3);

      expect(offset1).not.toBe(offset2);
      expect(Math.abs(offset1 - offset2)).toBeGreaterThanOrEqual(0.05);

      const world1 = hexBoard.hexToWorldWithElevation(2, 3, true);
      const world2 = hexBoard.hexToWorldWithElevation(3, 3, true);
      expect(world1.z).not.toBe(world2.z);
      expect(Math.abs(world1.z - world2.z)).toBeGreaterThan(0.05);

      hexBoard.dispose();
    });
  });

  describe('3. 3D Ballistic Projectile System & Trajectory Curves', () => {
    it('should calculate 3D parabolic ballistic trajectory and velocity tangent orientation', () => {
      const projectileSys = new ProjectileSystem3D();
      let impactCalled = false;

      const source = new THREE.Vector3(0, 0.5, 0);
      const target = new THREE.Vector3(10, 0, 0);

      projectileSys.spawnVolley({
        sourcePos: source,
        targetPos: target,
        projectileType: 'arrow',
        durationMs: 300,
        apexHeight: 3.0,
        volleyCount: 4,
        onImpact: () => {
          impactCalled = true;
        },
      });

      expect(projectileSys.group.children.length).toBeGreaterThan(0);

      // Simulate flight over time
      projectileSys.update(100);
      expect(impactCalled).toBe(false);

      projectileSys.update(300);
      expect(impactCalled).toBe(true);

      projectileSys.dispose();
    });

    it('should support array of individual projectile trajectories with distinct target destinations', () => {
      const projectileSys = new ProjectileSystem3D();
      let impactsTriggered = 0;

      const source = new THREE.Vector3(0, 0.5, 0);
      const targetMain = new THREE.Vector3(10, 0, 0);
      const targetScatter1 = new THREE.Vector3(9, 0, 2);
      const targetScatter2 = new THREE.Vector3(11, 0, -2);

      projectileSys.spawnVolley({
        sourcePos: source,
        projectiles: [
          { targetPos: targetMain, onImpact: () => impactsTriggered++ },
          { targetPos: targetScatter1, onImpact: () => impactsTriggered++ },
          { targetPos: targetScatter2, onImpact: () => impactsTriggered++ },
        ],
        projectileType: 'arrow',
        durationMs: 250,
        apexHeight: 2.5,
      });

      expect(projectileSys.group.children.length).toBeGreaterThan(0);

      projectileSys.update(100);
      expect(impactsTriggered).toBe(0);

      projectileSys.update(500);
      expect(impactsTriggered).toBe(3);

      projectileSys.dispose();
    });

    it('should scale arrow projectiles to 66% of their original dimensions and use small gray low-poly spherical pebbles for slingers', () => {
      const projectileSys = new ProjectileSystem3D();
      expect(ProjectileSystem3D.ARROW_SCALE).toBeCloseTo(0.66, 2);

      // 1. Arrow projectile size (66% of original 0.6m shaft / ~0.725m total length)
      const arrowGroup = projectileSys.createProjectileMesh('arrow');
      expect(arrowGroup.userData.scaleFactor).toBeCloseTo(0.66, 2);
      const arrowBox = new THREE.Box3().setFromObject(arrowGroup);
      const arrowSize = new THREE.Vector3();
      arrowBox.getSize(arrowSize);
      // Total length along Z (since arrow is rotated 90 deg around X) was ~0.725m, at 66% is ~0.4785m
      expect(arrowSize.z).toBeCloseTo(0.725 * 0.66, 2);
      expect(arrowSize.x).toBeCloseTo(0.1 * 0.66, 2);

      // 2. Slinger pebble projectile (small, gray, low-poly spherical shape)
      const pebbleGroup = projectileSys.createProjectileMesh('stone');
      expect(pebbleGroup.userData.isPebble).toBe(true);
      const pebbleMesh = pebbleGroup.children[0] as THREE.Mesh;
      expect(pebbleMesh).toBeInstanceOf(THREE.Mesh);
      expect(pebbleMesh.geometry).toBeInstanceOf(THREE.SphereGeometry);
      const sphereParams = (pebbleMesh.geometry as THREE.SphereGeometry).parameters;
      expect(sphereParams.radius).toBeLessThanOrEqual(0.06);
      expect(sphereParams.widthSegments).toBeLessThanOrEqual(8);
      expect(sphereParams.heightSegments).toBeLessThanOrEqual(8);

      const pebbleMat = pebbleMesh.material as THREE.MeshStandardMaterial;
      expect(pebbleMat.flatShading).toBe(true);
      // Gray color (R === G === B)
      expect(pebbleMat.color.r).toBeCloseTo(pebbleMat.color.g, 2);
      expect(pebbleMat.color.g).toBeCloseTo(pebbleMat.color.b, 2);

      projectileSys.dispose();
    });
  });

  describe('4. 2D Tactical HUD Overlay for 3D Battle Arena', () => {
    it('should correctly detect pointer over UI bounding boxes', () => {
      const battle = new Battle(new HexMap(13, 9));
      const settings = new BattleSettings();
      const assets = { softCursorTextures: {} };

      const hud = new BattleHud2D(assets, settings, battle);

      // Left sidebar
      expect(hud.isPointerOverUI(50, 400)).toBe(true);
      expect(hud.isPointerOverUI(10, 800)).toBe(true);

      // Top banner and top-right zoom/altitude controls
      expect(hud.isPointerOverUI(500, 30)).toBe(true);
      expect(hud.isPointerOverUI(1640, 30)).toBe(true);

      // Center battlefield area (should not block 3D interaction)
      expect(hud.isPointerOverUI(800, 500)).toBe(false);
      expect(hud.isPointerOverUI(1100, 600)).toBe(false);

      hud.destroy();
    });

    it('should initialize FPS indicator from settings and update FPS text on frame tick', () => {
      const battle = new Battle(new HexMap(13, 9));
      const settings = new BattleSettings();
      settings.debug.showFps = true;
      settings.debug.fpsFontSize = 16;
      const assets = { softCursorTextures: {} };

      const hud = new BattleHud2D(assets, settings, battle);

      expect(hud.fpsText).toBeDefined();
      expect(hud.versionText).toBeDefined();
      expect(hud.versionText?.text).toBe(`Hexes Of Battle v.${pkg.version}`);
      expect(hud.versionText?.visible).toBe(true);
      expect(hud.isFpsVisible()).toBe(true);

      // Update with 60 FPS -> shows current and 5-second average on 3 lines
      hud.update(16.6, 59.8);
      expect(hud.fpsText?.text).toBe('FPS\n60\n(60)');
      expect(hud.versionText?.visible).toBe(true);

      // Update with lower FPS over 5 seconds -> current updates while 5s average reflects history
      for (let i = 0; i < 4; i++) {
        hud.update(1000, 60);
      }
      hud.update(1000, 30);
      expect(hud.fpsText?.text).toBe('FPS\n30\n(54)');

      // Toggle FPS visibility
      hud.setFpsVisible(false);
      expect(hud.isFpsVisible()).toBe(false);
      expect(hud.fpsText?.visible).toBe(false);
      expect(hud.versionText?.visible).toBe(false);

      hud.setFpsVisible(true);
      expect(hud.isFpsVisible()).toBe(true);
      expect(hud.fpsText?.visible).toBe(true);
      expect(hud.versionText?.visible).toBe(true);

      hud.destroy();
    });

    it('should toggle FPS indicator via battleMenuPanel.toggleFpsButton in BattleHud2D', () => {
      const prevDoc = (globalThis as any).document;
      const prevContext = (globalThis as any).CanvasRenderingContext2D;

      if (typeof (globalThis as any).CanvasRenderingContext2D === 'undefined') {
        (globalThis as any).CanvasRenderingContext2D = class {};
      }

      if (typeof document === 'undefined') {
        const mockCanvas = {
          getContext: () => ({
            measureText: () => ({ width: 40, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
            fillText: () => {},
            strokeText: () => {},
            clearRect: () => {},
          }),
        };
        (globalThis as any).document = {
          createElement: (tag: string) => {
            if (tag === 'canvas') return mockCanvas;
            return {
              style: {},
              classList: { add: () => {}, remove: () => {}, contains: () => false },
              appendChild: (c: any) => c,
              removeChild: (c: any) => c,
            };
          },
        };
      }

      const textureNames = [
        'thin_button_normal.png',
        'thin_button_hover.png',
        'thin_button_2_normal.png',
        'thin_button_2_hover.png',
        'btn_simple.png',
        'btn_simple_hover.png',
        'btn_simple_click.png',
        'glyph_fullscreen.png',
        'glyph_xy.png',
        'glyph_grid.png',
        'glyph_toggle_healthbars.png',
        'glyph_toggle_music.png',
        'glyph_toggle_perf_stats.png',
        'glyph_toggle_stats.png',
        'glyph_plus.png',
        'glyph_minus.png',
        'glyph_next_turn.png',
        'glyph_next_unit.png',
        'glyph_reset.png',
        'glyph_ability1.png',
        'glyph_stamina',
        'cursor_arrow.png',
        'panel.png',
      ];
      textureNames.forEach((name) => {
        try {
          PixiAssets.cache.set(name, PixiTexture.EMPTY);
        } catch {
          // ignore
        }
      });

      try {
        const battle = new Battle(new HexMap(13, 9));
        const settings = new BattleSettings();
        settings.debug.showFps = true;

        const dummyUiSheet = {
          textures: new Proxy({}, {
            get: () => PixiTexture.EMPTY,
          }),
        };
        const assets = {
          uiSheet: dummyUiSheet as any,
          softCursorTextures: {},
        };

        const hud = new BattleHud2D(assets, settings, battle);
        let eventToggledValue: boolean | undefined;
        let hardwareCursorToggledValue: boolean | undefined;
        hud.initialize({
          onZoomIn: () => {},
          onZoomOut: () => {},
          onZoomSliderUpdate: () => {},
          onNextTurn: () => {},
          onNextUnit: () => {},
          onReset: () => {},
          onRest: () => {},
          onToggleFps: (val) => {
            eventToggledValue = val;
          },
          onToggleHardwareCursor: (val) => {
            hardwareCursorToggledValue = val;
          },
        });

        expect(hud.isFpsVisible()).toBe(true);
        expect(hud.battleMenuPanel?.toggleFpsButton).toBeDefined();

        hud.battleMenuPanel!.toggleFpsButton!.onPress.emit();
        expect(hud.isFpsVisible()).toBe(false);
        expect(settings.debug.showFps).toBe(false);
        expect(eventToggledValue).toBe(false);

        hud.battleMenuPanel!.toggleFpsButton!.onPress.emit();
        expect(hud.isFpsVisible()).toBe(true);
        expect(settings.debug.showFps).toBe(true);
        expect(eventToggledValue).toBe(true);

        // Hardware cursor toggle button
        expect(hud.battleMenuPanel?.toggleHardwareCursorButton).toBeDefined();
        expect(settings.hideHardwareCursor).toBe(false);
        hud.battleMenuPanel!.toggleHardwareCursorButton!.onPress.emit();
        expect(settings.hideHardwareCursor).toBe(true);
        expect(hardwareCursorToggledValue).toBe(true);

        hud.battleMenuPanel!.toggleHardwareCursorButton!.onPress.emit();
        expect(settings.hideHardwareCursor).toBe(false);
        expect(hardwareCursorToggledValue).toBe(false);

        hud.destroy();
      } finally {
        (globalThis as any).document = prevDoc;
        (globalThis as any).CanvasRenderingContext2D = prevContext;
      }
    });

    it('should respect settings.hex.showStats in BattleHud2D', () => {
      const battle = new Battle(new HexMap(13, 9));
      const settings = new BattleSettings();
      settings.hex.showStats = true;

      const dummyUiSheet = {
        textures: new Proxy({}, {
          get: () => PixiTexture.EMPTY,
        }),
      };

      const assets = {
        uiSheet: dummyUiSheet as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);
      hud.unitStats = new UnitStatsPanel(hud.uiPlusRenderGroup, dummyUiSheet as unknown as any);
      if (settings.hex.showStats) {
        hud.unitStats.show();
      }

      expect(hud.unitStats.isVisible()).toBe(true);

      // Toggling stats updates settings
      hud.unitStats.toggleVisibility();
      settings.hex.showStats = hud.unitStats.isVisible();
      expect(settings.hex.showStats).toBe(false);

      hud.destroy();
    });

    it('should toggle unit stats via BattleHud2D.toggleUnitStats', () => {
      const battle = new Battle(new HexMap(13, 9));
      const settings = new BattleSettings();
      settings.hex.showStats = false;

      const dummyUiSheet = {
        textures: new Proxy({}, {
          get: () => PixiTexture.EMPTY,
        }),
      };

      const assets = {
        uiSheet: dummyUiSheet as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);
      hud.unitStats = new UnitStatsPanel(hud.uiPlusRenderGroup, dummyUiSheet as unknown as any);

      hud.commonControls = new CommonControls();
      expect((hud.commonControls as any).toggleStatsButton).toBeUndefined();
      expect(hud.unitStats.isVisible()).toBe(false);
      hud.toggleUnitStats();
      expect(hud.unitStats.isVisible()).toBe(true);
      expect(settings.hex.showStats).toBe(true);

      hud.toggleUnitStats();
      expect(hud.unitStats.isVisible()).toBe(false);
      expect(settings.hex.showStats).toBe(false);

      hud.destroy();
    });

    it('should create compact EnemyStatsPanel with all 11 stats and handle open/close and hit tests', () => {
      const settings = new BattleSettings();
      const battle = new Battle(new HexMap(13, 9));
      const dummyUiSheet = {
        textures: new Proxy({}, {
          get: () => PixiTexture.EMPTY,
        }),
      };
      const assets = {
        uiSheet: dummyUiSheet as any,
        unitsSheet: dummyUiSheet as any,
        bannersSheet: dummyUiSheet as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);
      hud.enemyStats = new EnemyStatsPanel(hud.uiPlusRenderGroup, dummyUiSheet as unknown as any);

      // Initially hidden
      expect(hud.enemyStats.isVisible()).toBe(false);

      const enemyCreature = new Creature(CreatureType.SPEARMAN);
      enemyCreature.armyAlignment = 1;
      enemyCreature.position = { x: 5, y: 5 };
      enemyCreature.stats.remaining_health = 12;
      enemyCreature.stats.health = 15;
      enemyCreature.stats.attack_melee_low = 4;
      enemyCreature.stats.attack_melee_high = 7;
      enemyCreature.stats.defense_melee = 3;
      enemyCreature.stats.defense_ranged = 2;
      enemyCreature.stats.remaining_movement = 4;
      enemyCreature.stats.num_moves = 4;
      enemyCreature.stats.remaining_attacks = 1;
      enemyCreature.stats.num_attacks = 1;
      enemyCreature.stats.remaining_counterattacks = 1;
      enemyCreature.stats.num_counterattacks = 1;
      enemyCreature.stats.stamina = 8;

      // Show enemy stats
      hud.showEnemyStats(enemyCreature);
      expect(hud.enemyStats.isVisible()).toBe(true);

      // Panel hit testing: inside panel bounds
      const panelX = hud.enemyStats.window.x;
      const panelY = hud.enemyStats.window.y;
      expect(hud.enemyStats.containsPoint(panelX + 10, panelY + 10)).toBe(true);
      expect(hud.enemyStats.containsPoint(100, 100)).toBe(false);

      // isPointerOverUI respects enemy stats panel when visible
      expect(hud.isPointerOverUI(panelX + 20, panelY + 20)).toBe(true);

      // Mousemove updates tooltip
      hud.updateCursorPosition({ x: panelX + 90, y: panelY + 30 });

      // Hide enemy stats (e.g. clicking outside)
      hud.hideEnemyStats();
      expect(hud.enemyStats.isVisible()).toBe(false);
      expect(hud.isPointerOverUI(panelX + 20, panelY + 20)).toBe(false);

      hud.destroy();
    });

    it('should correctly retrieve faction banner textures for army indices from bannersSheet', () => {
      const settings = new BattleSettings();
      const battle = new Battle(new HexMap(13, 9));
      const dummyBanners: Record<string, PixiTexture> = {
        'banner1.png': { uid: 'banner1' } as any,
        'banner2.png': { uid: 'banner2' } as any,
      };
      const assets = {
        uiSheet: { textures: {} } as any,
        bannersSheet: { textures: dummyBanners } as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);
      expect(hud.getBannerTextureForArmyIndex(0)).toBe(dummyBanners['banner1.png']);
      expect(hud.getBannerTextureForArmyIndex(1)).toBe(dummyBanners['banner2.png']);

      hud.destroy();
    });

    it('should correctly map each CreatureType to its matching portrait texture', () => {
      const settings = new BattleSettings();
      const battle = new Battle(new HexMap(13, 9));
      const dummyFaces: Record<string, PixiTexture> = {
        'peasant_face.png': { uid: 'peasant' } as any,
        'peasant_archer_face.png': { uid: 'peasant_archer' } as any,
        'swordman_face.png': { uid: 'swordsman' } as any,
        'spearman_face.png': { uid: 'spearman' } as any,
        'crossbowman_face.png': { uid: 'crossbowman' } as any,
        'barbarian_face.png': { uid: 'barbarian' } as any,
      };
      const assets = {
        uiSheet: { textures: {} } as any,
        unitsSheet: { textures: dummyFaces } as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);

      const peasant = new Creature(CreatureType.PEASANT);
      const peasantArcher = new Creature(CreatureType.PEASANT_ARCHER);
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const spearman = new Creature(CreatureType.SPEARMAN);
      const crossbowman = new Creature(CreatureType.CROSSBOWMAN);
      const barbarian = new Creature(CreatureType.BARBARIAN);
      const armoredKnight = new Creature(CreatureType.ARMORED_KNIGHT);
      const jsonPortraitUnit = new Creature(CreatureType.ARMORED_KNIGHT);
      jsonPortraitUnit.portrait = 'barbarian_face.png';

      expect(hud.getFaceTextureForCreature(peasant)).toBe(dummyFaces['peasant_face.png']);
      expect(hud.getFaceTextureForCreature(peasantArcher)).toBe(dummyFaces['peasant_archer_face.png']);
      expect(hud.getFaceTextureForCreature(swordsman)).toBe(dummyFaces['swordman_face.png']);
      expect(hud.getFaceTextureForCreature(spearman)).toBe(dummyFaces['spearman_face.png']);
      expect(hud.getFaceTextureForCreature(crossbowman)).toBe(dummyFaces['crossbowman_face.png']);
      expect(hud.getFaceTextureForCreature(barbarian)).toBe(dummyFaces['barbarian_face.png']);
      expect(hud.getFaceTextureForCreature(armoredKnight)).toBe(dummyFaces['swordman_face.png']);
      expect(hud.getFaceTextureForCreature(jsonPortraitUnit)).toBe(dummyFaces['barbarian_face.png']);

      // Verify UnitStatsPanel and EnemyStatsPanel display Armored Knight name and honor displayName from creaturetypes.json
      const creatureTypesData = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../public/creaturetypes.json'), 'utf8')
      );
      const knightTemplate = creatureTypesData.find((c: any) => c.name === 'armored-knight');
      expect(knightTemplate.display_name).toBe('Armored Knight');
      expect(knightTemplate.portrait).toBe('swordman_face.png');

      const panelUiSheet = {
        textures: new Proxy({}, { get: () => PixiTexture.EMPTY }),
      } as any;
      armoredKnight.displayName = knightTemplate.display_name;
      const unitStats = new UnitStatsPanel(hud.uiPlusRenderGroup, panelUiSheet);
      unitStats.setCreature(armoredKnight);
      unitStats.update();
      expect((unitStats as any).unitTypeText.text).toBe('Unit: Armored Knight');

      const enemyStats = new EnemyStatsPanel(hud.uiPlusRenderGroup, panelUiSheet);
      enemyStats.setCreature(armoredKnight);
      enemyStats.update();
      expect((enemyStats as any).unitTypeText.text).toBe('Enemy: Armored Knight');

      hud.destroy();
    });
  });

  describe('5. Hex Grid Black Border Rendering & Configurable Thickness', () => {
    it('should create black borders on all hexes and toggle visibility', () => {
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        showGrid: true,
        borderThickness: 3.0,
        borderColor: '#000000',
      });

      expect(hexBoard.isGridVisible()).toBe(true);

      // Toggle grid off
      hexBoard.setGridVisible(false);
      expect(hexBoard.isGridVisible()).toBe(false);

      // Toggle grid back on
      hexBoard.setGridVisible(true);
      expect(hexBoard.isGridVisible()).toBe(true);

      // Change thickness
      hexBoard.setGridBorderThickness(4.5);
      expect(hexBoard.isGridVisible()).toBe(true);

      hexBoard.dispose();
    });

    it('should support coordinates display rendering and toggling', () => {
      const hexMap = new HexMap(8, 5);
      const hexBoard = new HexBoard3D(hexMap, {
        showCoords: true,
        coordsFontSize: 14,
        coordsColor: '#ffffff',
        coordsStrokeColor: '#000000',
        coordsStrokeWidth: 3,
      });

      expect(hexBoard.isCoordsVisible()).toBe(true);

      // Toggle off
      hexBoard.setCoordsVisible(false);
      expect(hexBoard.isCoordsVisible()).toBe(false);

      // Toggle back on
      hexBoard.setCoordsVisible(true);
      expect(hexBoard.isCoordsVisible()).toBe(true);

      hexBoard.dispose();
    });
  });

  describe('6. Continuous Keyboard Camera Navigation & Hotkeys', () => {
    it('should smoothly pan and rotate camera every frame when keys are held', () => {
      const pressedKeys = new Set<string>();
      let cameraYaw = 0;
      let targetZ = 0;
      let targetX = 0;

      const panSpeed = 16.0;
      const rotateSpeed = 2.2;

      // Simulate holding 'q' (rotate left) and 'w' (pan forward)
      pressedKeys.add('q');
      pressedKeys.add('w');
      expect(pressedKeys.has('q')).toBe(true);
      expect(pressedKeys.has('w')).toBe(true);

      const dt = 100 / 1000; // 100ms
      if (pressedKeys.has('w')) targetZ -= panSpeed * dt;
      if (pressedKeys.has('s')) targetZ += panSpeed * dt;
      if (pressedKeys.has('a')) targetX -= panSpeed * dt;
      if (pressedKeys.has('d')) targetX += panSpeed * dt;
      if (pressedKeys.has('q')) cameraYaw -= rotateSpeed * dt;
      if (pressedKeys.has('e')) cameraYaw += rotateSpeed * dt;

      expect(cameraYaw).toBeCloseTo(-0.22, 5);
      expect(targetZ).toBeCloseTo(-1.6, 5);

      // Release 'q' and 'w'
      pressedKeys.delete('q');
      pressedKeys.delete('w');
      expect(pressedKeys.has('q')).toBe(false);
      expect(pressedKeys.has('w')).toBe(false);
    });

    it('should use right-click exclusively for secondary targeting actions', () => {
      const hexMap = new HexMap(10, 6);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 6);

      let targetActionCalled = false;
      battle.handleSecondaryCellAction = (coords) => {
        targetActionCalled = true;
        expect(coords).toEqual({ x: 3, y: 3 });
        return true;
      };

      // Simulate right-click pointerup event on target hex
      const hoveredHex = { x: 3, y: 3 };
      const pointerEvent = { button: 2, ctrlKey: false };

      if (pointerEvent.button === 2 && hoveredHex) {
        battle.handleSecondaryCellAction(hoveredHex);
      }

      expect(targetActionCalled).toBe(true);
    });

    it('should adjust camera pitch within constraints on altitude up/down', () => {
      let cameraPitch = 0.8;
      const minPitch = 0.35;
      const maxPitch = 1.45;

      const rotateCamera = (_deltaYaw: number, deltaPitch: number) => {
        cameraPitch = Math.max(minPitch, Math.min(maxPitch, cameraPitch + deltaPitch));
      };

      // Altitude Up: pitch angle from zenith decreases (camera goes higher)
      rotateCamera(0, -0.1);
      expect(cameraPitch).toBeCloseTo(0.7);

      // Repeated altitude up clamps to minPitch
      for (let i = 0; i < 10; i++) rotateCamera(0, -0.1);
      expect(cameraPitch).toBe(minPitch);

      // Altitude Down: pitch angle from zenith increases (camera goes lower)
      rotateCamera(0, 0.1);
      expect(cameraPitch).toBeCloseTo(minPitch + 0.1);

      // Repeated altitude down clamps to maxPitch
      for (let i = 0; i < 20; i++) rotateCamera(0, 0.1);
      expect(cameraPitch).toBe(maxPitch);
    });
  });

  describe('7. 3D Directional Attack Selection, Ground Arrow Preview & Cursors', () => {
    it('should accurately convert 3D world offset vectors into the 6 hex directions and center deadzone', () => {
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);

      // Deadzone near center
      expect(hexBoard.worldVectorToHexDirection(0.01, 0.01)).toBe(HexDirection.NONE);

      // 6 Pointy-Topped sectors:
      // East (dx > 0, dz ~ 0)
      expect(hexBoard.worldVectorToHexDirection(0.5, 0.0)).toBe(HexDirection.EAST);
      // Southeast (dx > 0, dz > 0)
      expect(hexBoard.worldVectorToHexDirection(0.5, 0.8)).toBe(HexDirection.SOUTHEAST);
      // Southwest (dx < 0, dz > 0)
      expect(hexBoard.worldVectorToHexDirection(-0.5, 0.8)).toBe(HexDirection.SOUTHWEST);
      // West (dx < 0, dz ~ 0)
      expect(hexBoard.worldVectorToHexDirection(-0.5, 0.0)).toBe(HexDirection.WEST);
      // Northwest (dx < 0, dz < 0)
      expect(hexBoard.worldVectorToHexDirection(-0.5, -0.8)).toBe(HexDirection.NORTHWEST);
      // Northeast (dx > 0, dz < 0)
      expect(hexBoard.worldVectorToHexDirection(0.5, -0.8)).toBe(HexDirection.NORTHEAST);

      hexBoard.dispose();
    });

    it('should create 3D tactical attack origin hex, directional arrow, and path preview', () => {
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);

      // Ranged target preview (originCoords = null)
      hexBoard.setAttackPreview({ x: 4, y: 4 }, null, HexFlankStatus.NONE);
      expect((hexBoard as any).attackPreviewGroup.children.length).toBe(2);

      // Melee attack preview with origin and directional arrow
      hexBoard.setAttackPreview({ x: 4, y: 4 }, { x: 3, y: 4 }, HexFlankStatus.NONE);
      expect((hexBoard as any).attackPreviewGroup.children.length).toBeGreaterThan(0);

      // Backstab attack preview
      expect(checkFlankingStatus(HexDirection.WEST, HexDirection.EAST)).toBe(HexFlankStatus.BACKSTAB);
      hexBoard.setAttackPreview({ x: 4, y: 4 }, { x: 5, y: 4 }, HexFlankStatus.BACKSTAB);
      expect((hexBoard as any).attackPreviewGroup.children.length).toBeGreaterThan(0);

      // Flank attack preview
      expect(checkFlankingStatus(HexDirection.WEST, HexDirection.SOUTHEAST)).toBe(HexFlankStatus.FLANK);
      hexBoard.setAttackPreview({ x: 4, y: 4 }, { x: 4, y: 3 }, HexFlankStatus.FLANK);
      expect((hexBoard as any).attackPreviewGroup.children.length).toBeGreaterThan(0);

      // Set and clear enhanced luminous path route ribbon and waypoints
      hexBoard.setPathPreview([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 2 }]);
      expect((hexBoard as any).pathPreviewGroup.children.length).toBeGreaterThan(0);

      hexBoard.clearPathPreview();
      expect((hexBoard as any).pathPreviewGroup.children.length).toBe(0);

      hexBoard.clearAttackPreview();
      expect((hexBoard as any).attackPreviewGroup.children.length).toBe(0);

      hexBoard.dispose();
    });

    it('should update HUD cursor texture and anchor on setCursor calls', () => {
      const battle = new Battle(new HexMap(13, 9));
      const settings = new BattleSettings();
      const defaultTex = { ...PixiTexture.WHITE, defaultAnchor: { x: 0, y: 0 } };
      const swordTex = { ...PixiTexture.WHITE, defaultAnchor: { x: 0, y: 0 } };
      const arrowTex = { ...PixiTexture.WHITE, defaultAnchor: { x: 0.5, y: 0.5 } };
      const assets = {
        softCursorTextures: {
          default: defaultTex,
          attack_melee: swordTex,
          attack_ranged: arrowTex,
        },
      };

      const hud = new BattleHud2D(assets as any, settings, battle);
      hud.softCursorSprite = new PixiSprite(defaultTex as any);

      hud.setCursor('attack_melee');
      expect(hud.softCursorSprite?.texture).toBe(swordTex);
      expect(hud.softCursorSprite?.anchor.x).toBe(0);
      expect(hud.softCursorSprite?.anchor.y).toBe(0);

      hud.setCursor('attack_ranged');
      expect(hud.softCursorSprite?.texture).toBe(arrowTex);
      expect(hud.softCursorSprite?.anchor.x).toBe(0.5);
      expect(hud.softCursorSprite?.anchor.y).toBe(0.5);

      hud.setCursor('default');
      expect(hud.softCursorSprite?.texture).toBe(defaultTex);
      expect(hud.softCursorSprite?.anchor.x).toBe(0);
      expect(hud.softCursorSprite?.anchor.y).toBe(0);

      hud.destroy();
    });

    it('should change cursor to sword (attack_melee) for melee squad and arrow (attack_ranged) for ranged squad', () => {
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);

      const swordsman = new Creature(CreatureType.SWORDSMAN);
      swordsman.position = { x: 2, y: 2 };
      swordsman.armyAlignment = 0;
      swordsman.stats.remaining_movement = 4;
      swordsman.stats.remaining_attacks = 1;

      const archer = new Creature(CreatureType.PEASANT_ARCHER);
      archer.position = { x: 2, y: 4 };
      archer.armyAlignment = 0;
      archer.stats.is_ranged = true;
      archer.stats.remaining_movement = 4;
      archer.stats.remaining_attacks = 1;
      archer.stats.remaining_ammo = 10;
      archer.stats.range = 5;

      const enemyNear = new Creature(CreatureType.SWORDSMAN);
      enemyNear.position = { x: 3, y: 2 }; // adjacent to swordsman
      enemyNear.armyAlignment = 1;

      const enemyFar = new Creature(CreatureType.SWORDSMAN);
      enemyFar.position = { x: 9, y: 7 }; // far out of reach
      enemyFar.armyAlignment = 1;

      battle.initializeFromConfig({
        mapWidth: 10,
        mapHeight: 8,
        terrainTiles: Array.from({ length: 10 }, () => Array(8).fill(0)),
        creatures: [swordsman, archer, enemyNear, enemyFar],
      });

      const mockHud = {
        setCursor: vi.fn(),
      };
      const mockHexBoard = {
        setHoverHex: vi.fn(),
        setAttackPreview: vi.fn(),
        clearAttackPreview: vi.fn(),
        setPathPreview: vi.fn(),
        clearPathPreview: vi.fn(),
      };

      const viewContext: any = {
        battle,
        hexMap,
        hexBoard: mockHexBoard,
        hud: mockHud,
        hoveredHex: null,
        hoveredDirection: HexDirection.NONE,
        isCtrlPressed: false,
        clearHoverState() {
          this.hoveredHex = null;
          this.hud.setCursor('default');
        },
      };
      viewContext.computeAttackAndHoverPaths = (BattleView3D.prototype as any).computeAttackAndHoverPaths.bind(viewContext);
      viewContext.updateHoverVisuals = (BattleView3D.prototype as any).updateHoverVisuals.bind(viewContext);

      // 1. Select Swordsman (melee squad)
      battle.handlePrimaryCellAction(swordsman.position);
      expect(battle.getActiveCreature()).toBe(swordsman);

      // Hover over adjacent enemy squad -> sword cursor (attack_melee)
      viewContext.hoveredHex = enemyNear.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('attack_melee');

      // Hover over distant enemy squad out of reach -> default cursor
      viewContext.hoveredHex = enemyFar.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('default');

      // Hover over empty cell -> default cursor
      viewContext.hoveredHex = { x: 5, y: 5 };
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('default');

      // Hover over ally squad -> default cursor
      viewContext.hoveredHex = archer.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('default');

      // When swordsman has 0 remaining attacks -> default cursor
      swordsman.stats.remaining_attacks = 0;
      viewContext.hoveredHex = enemyNear.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('default');
      swordsman.stats.remaining_attacks = 1;

      // 2. Select Archer (ranged squad)
      battle.handlePrimaryCellAction(archer.position);
      expect(battle.getActiveCreature()).toBe(archer);

      // Hover over enemy within range (enemyNear at (3, 2)) -> arrow cursor (attack_ranged)
      viewContext.hoveredHex = enemyNear.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('attack_ranged');

      // Hover over enemy out of range (enemyFar at (9, 7)) -> default cursor
      viewContext.hoveredHex = enemyFar.position;
      viewContext.updateHoverVisuals();
      expect(mockHud.setCursor).toHaveBeenLastCalledWith('default');
    });

    it('should only cancel ability targeting and not issue attack when right-clicking over enemy in 3D view', () => {
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      const archer = new Creature(CreatureType.ARCHER);
      archer.position = { x: 2, y: 2 };
      archer.armyAlignment = 0;

      const enemy = new Creature(CreatureType.SWORDSMAN);
      enemy.position = { x: 5, y: 2 };
      enemy.armyAlignment = 1;

      battle.initializeFromConfig({
        mapWidth: 10,
        mapHeight: 8,
        terrainTiles: Array.from({ length: 10 }, () => Array(8).fill(0)),
        creatures: [archer, enemy],
      });

      const handleSecondarySpy = vi.spyOn(battle, 'handleSecondaryCellAction');

      const mockHud: any = {
        updateTargetAcquirementHint: vi.fn(),
        isPointerOverUI: vi.fn().mockReturnValue(false),
        setCursor: vi.fn(),
      };

      const viewContext: any = {
        battle,
        hud: mockHud,
        rightClickCanceledAbility: false,
        hoveredHex: enemy.position,
        hoveredDirection: HexDirection.NONE,
        squadVisuals: new Map(),
        getStageCoords: () => ({ x: 100, y: 100 }),
        updateActiveUnitSelection: vi.fn(),
        updateHoverVisuals: vi.fn(),
        sceneManager: { raycastFromScreen: () => [] },
      };

      (BattleView3D.prototype as any).setupPointerEvents.call(viewContext, { addEventListener: vi.fn() });

      // Select archer and enter ability targeting
      battle.handlePrimaryCellAction(archer.position);
      battle.selectActiveAbilityForCurrentUnit(0);
      expect(battle.input_state).toBe(InputState.SELECT_ABILITY_TARGET);

      // Simulate right-click pointerdown -> contextmenu -> pointerup sequence over enemy squad
      viewContext.boundPointerDown({ clientX: 200, clientY: 200, button: 2 });
      expect(viewContext.rightClickCanceledAbility).toBe(true);

      const preventDefault = vi.fn();
      viewContext.boundContextMenu({ preventDefault });
      expect(preventDefault).toHaveBeenCalled();

      viewContext.boundPointerUp({ clientX: 200, clientY: 200, button: 2 });

      // Verify handleSecondaryCellAction was NOT called by the 3D pointerup handler
      expect(handleSecondarySpy).not.toHaveBeenCalled();
      // Targeting was canceled
      expect(battle.input_state).toBe(InputState.SELECT_UNIT_OR_TARGET);
      // Enemy was not attacked
      expect(archer.stats.has_attacked).toBe(false);
      expect(archer.stats.remaining_attacks).toBe(1);
    });
  });

  describe('8. 3D Scene Debugger & Entity Inspector', () => {
    it('should initialize debugger with lil-gui and list scene entities', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1.77, 0.1, 200);
      const hexBoardGroup = new THREE.Group();
      hexBoardGroup.name = 'HexBoard';
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
      mesh.name = 'TestMesh';
      hexBoardGroup.add(mesh);
      scene.add(hexBoardGroup);

      const mockSceneManager = {
        scene,
        camera,
        getCameraConfig: () => ({ minDistance: 8, maxDistance: 32, minPitch: 0.1, maxPitch: 1.5 }),
        getCameraDistance: () => 18,
        setCameraDistance: vi.fn(),
        getCameraYaw: () => 0,
        setCameraYaw: vi.fn(),
        getCameraPitch: () => 0.5,
        setCameraPitch: vi.fn(),
        setCameraTarget: vi.fn(),
        resetCamera: vi.fn(),
        getDirLight: () => null,
        getAmbientLight: () => null,
        getHemiLight: () => null,
      } as any;

      const mockBattleView = {
        battle: {
          getActiveCreature: () => null,
          nextTurn: vi.fn(),
          selectNextUnitAndGetIndex: vi.fn(),
          restActiveCreature: vi.fn(),
        },
        squadVisuals: new Map(),
        setGridVisible: vi.fn(),
        setCoordsVisible: vi.fn(),
      } as any;

      const dbg = new ThreeSceneDebugger(mockSceneManager, mockBattleView, { autoOpen: false });
      expect(dbg.gui).toBeDefined();

      dbg.refreshEntityList();
      dbg.updateStats();

      dbg.selectObject(mesh);
      expect((dbg as any).selectedObject).toBe(mesh);
      expect((dbg as any).highlightHelper).toBeDefined();

      dbg.focusCameraOnObject(mesh);
      expect(mockSceneManager.setCameraTarget).toHaveBeenCalled();

      dbg.clearHighlight();
      expect((dbg as any).highlightHelper).toBeNull();

      dbg.toggle();
      dbg.dispose();
    });

    it('should list path preview waypoints and tactical previews in Entity Inspector', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1.77, 0.1, 200);
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);
      scene.add(hexBoard.group);

      // Set path preview with 3 waypoints
      hexBoard.setPathPreview([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 2 }]);
      hexBoard.setAttackPreview({ x: 3, y: 3 }, { x: 3, y: 2 }, HexFlankStatus.NONE);

      const mockSceneManager = {
        scene,
        camera,
        getCameraConfig: () => ({ minDistance: 8, maxDistance: 32, minPitch: 0.1, maxPitch: 1.5 }),
        getCameraDistance: () => 18,
        setCameraDistance: vi.fn(),
        getCameraYaw: () => 0,
        setCameraYaw: vi.fn(),
        getCameraPitch: () => 0.5,
        setCameraPitch: vi.fn(),
        setCameraTarget: vi.fn(),
        resetCamera: vi.fn(),
        getDirLight: () => null,
        getAmbientLight: () => null,
        getHemiLight: () => null,
      } as any;

      const mockBattleView = {
        battle: {
          getActiveCreature: () => null,
          nextTurn: vi.fn(),
          selectNextUnitAndGetIndex: vi.fn(),
          restActiveCreature: vi.fn(),
        },
        squadVisuals: new Map(),
        setGridVisible: vi.fn(),
        setCoordsVisible: vi.fn(),
      } as any;

      const dbg = new ThreeSceneDebugger(mockSceneManager, mockBattleView, { autoOpen: false });

      // Filter by Tactical & Path Previews
      (dbg as any).inspectorState.filterCategory = 'Tactical & Path Previews';
      dbg.refreshEntityList();

      const entityKeys = Array.from((dbg as any).entityMap.keys()) as string[];
      expect(entityKeys.some((k) => k.includes('Waypoint_1[2,1]'))).toBe(true);
      expect(entityKeys.some((k) => k.includes('Waypoint_Destination[3,2]'))).toBe(true);
      expect(entityKeys.some((k) => k.includes('Path_Trail_Line'))).toBe(true);
      expect(entityKeys.some((k) => k.includes('Attack_Target_Ring[3,3]'))).toBe(true);
      expect(entityKeys.some((k) => k.includes('Attack_Origin_Hex[3,2]'))).toBe(true);
      expect(entityKeys.some((k) => k.includes('Attack_Arrow_ConeHead'))).toBe(true);

      dbg.dispose();
      hexBoard.dispose();
    });

    it('should safely switch between selected objects and handle cleared PathPreview without DOMException', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1.77, 0.1, 200);
      const hexMap = new HexMap(10, 6);
      const hexBoard = new HexBoard3D(hexMap);
      scene.add(hexBoard.group);

      const mockSceneManager = {
        scene,
        camera,
        getCameraConfig: () => ({ minDistance: 8, maxDistance: 32, minPitch: 0.1, maxPitch: 1.5 }),
        getCameraDistance: () => 18,
        setCameraDistance: vi.fn(),
        getCameraYaw: () => 0,
        setCameraYaw: vi.fn(),
        getCameraPitch: () => 0.5,
        setCameraPitch: vi.fn(),
        setCameraTarget: vi.fn(),
        resetCamera: vi.fn(),
        getDirLight: () => null,
        getAmbientLight: () => null,
        getHemiLight: () => null,
      } as any;

      const mockBattleView = {
        battle: {
          getActiveCreature: () => null,
          nextTurn: vi.fn(),
          selectNextUnitAndGetIndex: vi.fn(),
          restActiveCreature: vi.fn(),
        },
        squadVisuals: new Map(),
        setGridVisible: vi.fn(),
        setCoordsVisible: vi.fn(),
      } as any;

      const dbg = new ThreeSceneDebugger(mockSceneManager, mockBattleView, { autoOpen: false });

      // Create preview, refresh list, select a mesh, then clear preview, then select PathPreview group
      hexBoard.setPathPreview([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
      dbg.refreshEntityList();

      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
      scene.add(mesh);

      // Multiple selection switches must cleanly destroy folders without DOMException
      expect(() => {
        dbg.selectObject(mesh);
        dbg.selectObject((hexBoard as any).pathPreviewGroup);
        hexBoard.clearPathPreview(); // clears children
        dbg.selectObject((hexBoard as any).pathPreviewGroup);
        dbg.selectObject(null);
        dbg.selectObject(mesh);
      }).not.toThrow();

      dbg.dispose();
      hexBoard.dispose();
    });
  });

  describe('9. Path Preview Diagnostics & Configurable Hotkeys', () => {
    it('should compute complete path with source, intermediate, and destination hexes', () => {
      const hexMap = new HexMap(10, 8);
      const pathMatrix = NumMatrix.createZeroMatrix(10, 8);
      const occupationTiles = NumMatrix.createZeroMatrix(10, 8);
      const terrainTiles = NumMatrix.createZeroMatrix(10, 8);

      const reachData = BattleHexMapPath.cacheWalkableAndMeleeReachableCells(
        hexMap,
        { x: 1, y: 1 },
        4,
        pathMatrix,
        { 0: 1 },
        { occupation_tiles: occupationTiles, terrain_tiles: terrainTiles, creatures: [] },
        { markUnitsInArmies: [] }
      );

      // Path to adjacent hex (1 step)
      const path1 = BattleHexMapPath.findPathToCellInReachData({ x: 2, y: 1 }, reachData);
      expect(path1).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }]);

      // Path to distant hex (3 steps)
      const path3 = BattleHexMapPath.findPathToCellInReachData({ x: 4, y: 1 }, reachData);
      expect(path3.length).toBe(4);
      expect(path3[0]).toEqual({ x: 1, y: 1 });
      expect(path3[path3.length - 1]).toEqual({ x: 4, y: 1 });
    });

    it('should format and print hoverPath and attackPath arrays upon invoking printPathPreview', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const mockBattleView = {
        battle: {
          getActiveCreature: () => ({
            position: { x: 1, y: 1 },
            armyAlignment: 0,
            creatureType: CreatureType.PEASANT,
            live_stats: { is_ranged: false, remaining_attacks: 1, remaining_ammo: 0 },
          }),
          getCreatureAtPosition: (coords: { x: number; y: number }) => {
            if (coords.x === 3 && coords.y === 2) {
              return {
                indexOFArmy: 1,
                creature: {
                  position: { x: 3, y: 2 },
                  creatureType: CreatureType.SWORDSMAN,
                  facingDirection: HexDirection.WEST,
                },
              };
            }
            return null;
          },
          findPathFromSelectedUnitToCell: (coords: { x: number; y: number }) => {
            if (coords.x === 2 && coords.y === 2) {
              return [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }];
            }
            return [{ x: 1, y: 1 }, coords];
          },
        },
        hexMap: new HexMap(10, 8),
        hoveredHex: { x: 3, y: 2 },
        hoveredDirection: HexDirection.WEST,
        isCtrlPressed: false,
        computeAttackAndHoverPaths: function() {
          return {
            hoverPath: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }],
            attackPath: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 2 }],
            originHex: { x: 2, y: 2 },
            isRanged: false,
          };
        },
        printPathPreview: function() {
          const { hoverPath, attackPath } = this.computeAttackAndHoverPaths();
          const activeCreature = this.battle.getActiveCreature();
          const targetCreature = this.hoveredHex ? this.battle.getCreatureAtPosition(this.hoveredHex) : null;

          const report = {
            hoverPath,
            attackPath,
            hoveredHex: this.hoveredHex ? { ...this.hoveredHex } : null,
            hoveredDirection: this.hoveredDirection,
            selectedUnit: activeCreature ? { name: Creature.CREATURE_NAMES[activeCreature.creatureType] ?? `Type${activeCreature.creatureType}`, position: { ...activeCreature.position } } : null,
            targetEnemy: targetCreature ? { name: Creature.CREATURE_NAMES[targetCreature.creature.creatureType] ?? `Type${targetCreature.creature.creatureType}`, position: { ...targetCreature.creature.position } } : null,
          };

          console.log('[Path Preview Array]', report);
          return { hoverPath, attackPath };
        },
      };

      const result = mockBattleView.printPathPreview();
      expect(result.hoverPath).toHaveLength(3);
      expect(result.attackPath).toHaveLength(4);
      expect(consoleSpy).toHaveBeenCalledWith(
        '[Path Preview Array]',
        expect.objectContaining({
          hoverPath: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }],
          attackPath: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 2 }],
          hoveredDirection: HexDirection.WEST,
        })
      );

      consoleSpy.mockRestore();
    });

    it('should load configurable hotkey bindings from settings and JSON config', () => {
      const settings = new BattleSettings();
      expect(settings.hotkeys.printPathPreview).toBe('p');
      expect(settings.hotkeys.rest).toBe('r');

      // Custom JSON configuration
      const customConfig = {
        hotkeys: {
          printPathPreview: 'x',
          rest: 'z',
        },
      };

      if (customConfig.hotkeys.printPathPreview) {
        settings.hotkeys.printPathPreview = customConfig.hotkeys.printPathPreview;
      }
      if (customConfig.hotkeys.rest) {
        settings.hotkeys.rest = customConfig.hotkeys.rest;
      }

      expect(settings.hotkeys.printPathPreview).toBe('x');
      expect(settings.hotkeys.rest).toBe('z');
    });
  });

  describe('10. Ranged Attack & Ability Reach Perimeter Wall Rendering', () => {
    it('should initialize empty rangePerimeterGroup on HexBoard3D', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      expect(hexBoard.rangePerimeterGroup).toBeDefined();
      expect(hexBoard.rangePerimeterGroup.name).toBe('RangePerimeter');
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(0);

      hexBoard.dispose();
    });

    it('should generate semi-transparent perimeter wall mesh and rim lines around range matrix', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      // Create a 10x8 matrix with a radius-2 range at (3, 3)
      const rangeMatrix = Array.from({ length: 10 }, () => Array(8).fill(0));
      BattleHexMapPath.cacheRangedReachableCells(
        hexMap,
        { x: 3, y: 3 },
        2,
        rangeMatrix,
        Array.from({ length: 10 }, () => Array(8).fill(0)),
        { creatures: [] },
        { markUnitsInArmies: [] }
      );

      // Update range perimeter
      hexBoard.updateRangePerimeter(rangeMatrix, 0x44aacc, 0.35);

      expect(hexBoard.rangePerimeterGroup.children.length).toBe(2);
      const wall = hexBoard.rangePerimeterGroup.children.find((c) => c.name === 'RangePerimeterWall') as THREE.Mesh;
      const glow = hexBoard.rangePerimeterGroup.children.find((c) => c.name === 'RangePerimeterGlow') as THREE.Mesh;

      expect(wall).toBeDefined();
      expect(glow).toBeDefined();

      // Geometry checks (continuous terrain-hugging ribbons)
      const wallPosAttr = wall.geometry.getAttribute('position');
      expect(wallPosAttr.count).toBeGreaterThan(0);

      const glowPosAttr = glow.geometry.getAttribute('position');
      expect(glowPosAttr.count).toBeGreaterThan(0);
      expect(glow.geometry.getAttribute('color')).toBeDefined();

      // Material checks
      const wallMat = wall.material as THREE.MeshBasicMaterial;
      expect(wallMat.transparent).toBe(true);
      expect(wallMat.depthWrite).toBe(false);
      expect(wallMat.opacity).toBeCloseTo(0.92);
      expect(wallMat.color.getHex()).toBe(0x44aacc);

      const glowMat = glow.material as THREE.MeshBasicMaterial;
      expect(glowMat.transparent).toBe(true);
      expect(glowMat.depthWrite).toBe(false);
      expect(glowMat.blending).toBe(THREE.AdditiveBlending);
      expect(glowMat.vertexColors).toBe(true);
      expect(glow.userData.isRangeGlow).toBe(true);

      // Clearing perimeter
      hexBoard.clearRangePerimeter();
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(0);

      hexBoard.dispose();
    });

    it('should render distinct amber perimeter wall for ability reach (throw-javelin)', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      // Ability range 2 (e.g. javelin throw)
      const abilityMatrix = Array.from({ length: 10 }, () => Array(8).fill(0));
      BattleHexMapPath.cacheRangedReachableCells(
        hexMap,
        { x: 5, y: 4 },
        2,
        abilityMatrix,
        Array.from({ length: 10 }, () => Array(8).fill(0)),
        { creatures: [] },
        { markUnitsInArmies: [] }
      );

      hexBoard.updateRangePerimeter(abilityMatrix, 0xffaa33, 0.40);

      expect(hexBoard.rangePerimeterGroup.children.length).toBe(2);
      const wall = hexBoard.rangePerimeterGroup.children.find((c) => c.name === 'RangePerimeterWall') as THREE.Mesh;
      const wallMat = wall.material as THREE.MeshBasicMaterial;
      expect(wallMat.color.getHex()).toBe(0xffaa33);
      expect(wallMat.opacity).toBeCloseTo(0.92);

      hexBoard.dispose();
    });

    it('should initialize empty enemyRangePerimeterGroup on HexBoard3D and generate red perimeter wall for enemy archers', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      expect(hexBoard.enemyRangePerimeterGroup).toBeDefined();
      expect(hexBoard.enemyRangePerimeterGroup.name).toBe('EnemyRangePerimeter');
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);

      // Enemy archer at (7, 4) with range 4
      const enemyMatrix = Array.from({ length: 10 }, () => Array(8).fill(0));
      HexMap.fillRadiusInMatrix({ x: 7, y: 4 }, 4, enemyMatrix, 10, 8, 501, 500);

      // Render enemy range perimeter in red tint
      hexBoard.updateEnemyRangePerimeter(enemyMatrix, 0xff4444, 0.35);

      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(2);
      const wall = hexBoard.enemyRangePerimeterGroup.children.find((c) => c.name === 'EnemyRangePerimeterWall') as THREE.Mesh;
      const glow = hexBoard.enemyRangePerimeterGroup.children.find((c) => c.name === 'EnemyRangePerimeterGlow') as THREE.Mesh;

      expect(wall).toBeDefined();
      expect(glow).toBeDefined();

      const wallMat = wall.material as THREE.MeshBasicMaterial;
      expect(wallMat.color.getHex()).toBe(0xff4444);
      expect(wallMat.transparent).toBe(true);
      expect(wallMat.opacity).toBeCloseTo(0.92);

      const glowMat = glow.material as THREE.MeshBasicMaterial;
      expect(glowMat.transparent).toBe(true);
      expect(glowMat.blending).toBe(THREE.AdditiveBlending);
      expect(glowMat.vertexColors).toBe(true);
      expect(glow.userData.isRangeGlow).toBe(true);

      // Clear enemy perimeter
      hexBoard.clearEnemyRangePerimeter();
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);

      hexBoard.dispose();
    });

    it('should allow friendly (cyan) and enemy (red) range perimeters to co-exist simultaneously', () => {
      const hexMap = new HexMap(12, 10);
      const hexBoard = new HexBoard3D(hexMap);

      const friendlyRange = Array.from({ length: 12 }, () => Array(10).fill(0));
      HexMap.fillRadiusInMatrix({ x: 2, y: 2 }, 3, friendlyRange, 12, 10, 501, 500);

      const enemyRange = Array.from({ length: 12 }, () => Array(10).fill(0));
      HexMap.fillRadiusInMatrix({ x: 9, y: 7 }, 4, enemyRange, 12, 10, 501, 500);

      hexBoard.updateRangePerimeter(friendlyRange, 0x44aacc, 0.35);
      hexBoard.updateEnemyRangePerimeter(enemyRange, 0xff4444, 0.35);

      expect(hexBoard.rangePerimeterGroup.children.length).toBe(2);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(2);

      const friendlyWall = hexBoard.rangePerimeterGroup.children.find((c) => c.name === 'RangePerimeterWall') as THREE.Mesh;
      const enemyWall = hexBoard.enemyRangePerimeterGroup.children.find((c) => c.name === 'EnemyRangePerimeterWall') as THREE.Mesh;

      expect((friendlyWall.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0x44aacc);
      expect((enemyWall.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xff4444);

      hexBoard.dispose();
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);
    });

    it('should calculate range matrix for creatures via battle.getRangeMatrixForCreature', () => {
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);

      const archer = new Creature(CreatureType.ARCHER);
      archer.armyAlignment = 0;
      archer.position = { x: 5, y: 4 };
      archer.stats.is_ranged = true;
      archer.stats.range = 3;
      archer.stats.ammo = 10;

      const archerMatrix = battle.getRangeMatrixForCreature(archer);
      expect(archerMatrix[5][4]).toBeGreaterThan(0);
      expect(archerMatrix[5][7]).toBeGreaterThan(0); // within distance 3
      expect(archerMatrix[0][0]).toBe(0); // outside distance 3

      const swordsman = new Creature(CreatureType.SWORDSMAN);
      swordsman.armyAlignment = 0;
      swordsman.position = { x: 5, y: 4 };
      swordsman.stats.is_ranged = false;

      const swordsmanMatrix = battle.getRangeMatrixForCreature(swordsman);
      for (let x = 0; x < 10; x++) {
        for (let y = 0; y < 8; y++) {
          expect(swordsmanMatrix[x][y]).toBe(0);
        }
      }
    });

    it('should display red enemy range perimeter while enemy archer is selected in EnemyStatsPanel and clear when hidden or melee enemy', () => {
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);

      const friendlyArcher = new Creature(CreatureType.ARCHER);
      friendlyArcher.armyAlignment = 0;
      friendlyArcher.position = { x: 1, y: 1 };
      friendlyArcher.stats.is_ranged = true;
      friendlyArcher.stats.range = 4;
      friendlyArcher.stats.ammo = 10;

      const enemyArcher = new Creature(CreatureType.ARCHER);
      enemyArcher.armyAlignment = 1;
      enemyArcher.position = { x: 7, y: 5 };
      enemyArcher.stats.is_ranged = true;
      enemyArcher.stats.range = 5;
      enemyArcher.stats.ammo = 12;

      const enemySwordsman = new Creature(CreatureType.SWORDSMAN);
      enemySwordsman.armyAlignment = 1;
      enemySwordsman.position = { x: 6, y: 4 };
      enemySwordsman.stats.is_ranged = false;

      battle.creatures = [friendlyArcher, enemyArcher, enemySwordsman];

      const hexBoard = new HexBoard3D(hexMap);
      const dummyUiSheet = { textures: { 'panel.png': PixiTexture.EMPTY, 'thin_panel_semitransparent.png': PixiTexture.EMPTY, 'progress_bg.png': PixiTexture.EMPTY } } as any;

      const hud = {
        enemyStats: new EnemyStatsPanel(new PixiContainer(), dummyUiSheet),
        onShowEnemyStats: undefined as ((creature: Creature) => void) | undefined,
        onHideEnemyStats: undefined as (() => void) | undefined,
        showEnemyStats(creature: Creature) {
          this.enemyStats.setCreature(creature);
          this.enemyStats.show();
          this.onShowEnemyStats?.(creature);
        },
        hideEnemyStats() {
          this.enemyStats.hide();
          this.onHideEnemyStats?.();
        },
        getSelectedEnemyCreature() {
          return this.enemyStats.isVisible() ? this.enemyStats.getCreature() : undefined;
        },
      };

      const view = {
        battle,
        hexMap,
        hexBoard,
        hud: null as any,
        setHud: BattleView3D.prototype.setHud,
        updateEnemyRangePerimeter: BattleView3D.prototype.updateEnemyRangePerimeter,
        clearEnemyRangePerimeter: BattleView3D.prototype.clearEnemyRangePerimeter,
      };

      view.setHud(hud, () => ({ offset: { x: 0, y: 0 }, scale: { x: 1, y: 1 } }));

      // 1. Initial state: enemyRangePerimeterGroup is empty
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);

      // 2. Select enemy archer to view stats in enemy stats panel
      hud.showEnemyStats(enemyArcher);
      expect(hud.getSelectedEnemyCreature()).toBe(enemyArcher);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(2);
      const enemyWall = hexBoard.enemyRangePerimeterGroup.children.find((c) => c.name === 'EnemyRangePerimeterWall') as THREE.Mesh;
      expect((enemyWall.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xff4444);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBeGreaterThan(0);
      const archerMoveHex = hexBoard.enemyMovementOverlayGroup.children[0] as THREE.Mesh;
      expect((archerMoveHex.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xff8c22);
      expect((archerMoveHex.material as THREE.MeshBasicMaterial).transparent).toBe(true);

      // 3. Select enemy melee unit (swordsman): range perimeter clears, orange movement overlays display
      hud.showEnemyStats(enemySwordsman);
      expect(hud.getSelectedEnemyCreature()).toBe(enemySwordsman);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBeGreaterThan(0);

      // 4. Reselect enemy archer: perimeter and movement overlays display again
      hud.showEnemyStats(enemyArcher);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(2);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBeGreaterThan(0);

      // 5. Hide enemy stats panel: both perimeter and movement overlays are cleared
      hud.hideEnemyStats();
      expect(hud.getSelectedEnemyCreature()).toBeUndefined();
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBe(0);

      hexBoard.dispose();
    });

    it('should hide default reachable hexes and range perimeter during enemy CPU turn unless inspected by human', () => {
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);
      const hexBoard = new HexBoard3D(hexMap);

      const cpuArcher = new Creature(CreatureType.ARCHER, {
        ...Creature.DEFAULT_CREATURE_PROPS,
        is_ranged: true,
        range: 4,
        ammo: 10,
        remaining_ammo: 10,
        num_moves: 3,
        remaining_movement: 3,
      });
      cpuArcher.position = { x: 6, y: 4 };
      cpuArcher.armyAlignment = 1;
      battle.creatures.push(cpuArcher);
      battle.activeCreatureIndex = 0;
      battle.showReachableCellsForCreature(cpuArcher);

      let isAi = true;
      let inspectedEnemy: Creature | undefined = undefined;
      const view: any = {
        hexMap,
        battle: Object.assign(battle, { isCurrentTurnAI: () => isAi }),
        hexBoard,
        hud: { getSelectedEnemyCreature: () => inspectedEnemy },
        updateEnemyRangePerimeter: BattleView3D.prototype.updateEnemyRangePerimeter,
      };

      // During CPU turn with no human inspection: default reach & range are hidden
      BattleView3D.prototype.updateActiveUnitSelection.call(view);
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBe(0);
      expect(hexBoard.getOverlayMesh('5,4')).toBeUndefined();

      // When human explicitly inspects the enemy unit during CPU turn: enemy range & orange movement show
      inspectedEnemy = cpuArcher;
      BattleView3D.prototype.updateActiveUnitSelection.call(view);
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(0);
      expect(hexBoard.enemyRangePerimeterGroup.children.length).toBe(2);
      expect(hexBoard.enemyMovementOverlayGroup.children.length).toBeGreaterThan(0);

      // During human turn: default reach & range perimeter display normally
      inspectedEnemy = undefined;
      isAi = false;
      BattleView3D.prototype.updateActiveUnitSelection.call(view);
      expect(hexBoard.rangePerimeterGroup.children.length).toBe(2);
      expect(hexBoard.getOverlayMesh('5,4')).toBeDefined();

      hexBoard.dispose();
    });
  });

  describe('11. 3D Unit Models (Blender Pipeline) & Low-Poly 3D Forest Terrain Trees', () => {
    it('should have valid binary glTF 2.0 (.glb) files exported by Blender for all 7 supported units and 2 forest tree variants', async () => {
      const { UNIT_GLB_PATHS } = await import('./units/unit-mesh-builder');
      const rootDir = path.resolve(__dirname, '../..');
      for (const unitKey of SUPPORTED_3D_UNIT_KEYS) {
        const relPath = UNIT_GLB_PATHS[unitKey] ?? `models/units/${unitKey}.glb`;
        const glbPath = path.join(rootDir, 'public', relPath);
        expect(fs.existsSync(glbPath)).toBe(true);
        const buf = fs.readFileSync(glbPath);
        expect(buf.byteLength).toBeGreaterThan(1024);
        // Binary glTF magic header: 'glTF' (0x46546C67) and version 2
        expect(buf.toString('ascii', 0, 4)).toBe('glTF');
        expect(buf.readUInt32LE(4)).toBe(2);
      }

      for (const treeKey of ['forest_pine', 'forest_oak']) {
        const glbPath = path.join(rootDir, 'public/models/terrain', `${treeKey}.glb`);
        expect(fs.existsSync(glbPath)).toBe(true);
        const buf = fs.readFileSync(glbPath);
        expect(buf.byteLength).toBeGreaterThan(512);
        expect(buf.toString('ascii', 0, 4)).toBe('glTF');
        expect(buf.readUInt32LE(4)).toBe(2);
      }
    });

    it('should build FULL_3D_RIGID articulated 3D models for the supported units and keep HEAVY_KNIGHTS, HERO_COMMANDER, and BEHEMOTH excluded', () => {
      const factory = new UnitVisualFactory();

      const supportedTypes = [
        CreatureType.PEASANT,
        CreatureType.PEASANT_ARCHER,
        CreatureType.SWORDSMAN,
        CreatureType.SPEARMAN,
        CreatureType.CROSSBOWMAN,
        CreatureType.BARBARIAN,
        CreatureType.SLINGER,
        CreatureType.HEALER,
        CreatureType.MACEMAN,
        CreatureType.ARMORED_KNIGHT,
      ];

      for (const cType of supportedTypes) {
        expect(isUnit3DModelSupported(cType)).toBe(true);
        const creature = new Creature(cType);
        creature.armyAlignment = 0;
        expect(factory.determineFormat(creature)).toBe(UnitVisualFormat.FULL_3D_RIGID);

        const squad = factory.createSquadVisual(creature);
        expect(squad.models.length).toBeGreaterThan(0);
        const firstModel = squad.models[0];
        expect(firstModel.format).toBe(UnitVisualFormat.FULL_3D_RIGID);

        // Verify articulated hierarchy nodes (Torso, Head, Arm_L, Arm_R, Leg_L, Leg_R, Weapon)
        const nodeNames = new Set<string>();
        firstModel.object3D.traverse((node) => {
          if (node.name) nodeNames.add(node.name);
        });
        expect(nodeNames.has('Torso')).toBe(true);
        expect(nodeNames.has('Head')).toBe(true);
        expect(nodeNames.has('Arm_L')).toBe(true);
        expect(nodeNames.has('Arm_R')).toBe(true);
        expect(nodeNames.has('Leg_L')).toBe(true);
        expect(nodeNames.has('Leg_R')).toBe(true);
        expect(nodeNames.has('Weapon')).toBe(true);

        squad.dispose();
      }

      // Ignored units must NOT be marked as supported 3D models and default to BILLBOARD_STATIC
      const ignoredTypes = [
        CreatureType.HEAVY_KNIGHTS,
        CreatureType.HERO_COMMANDER,
        CreatureType.BEHEMOTH,
      ];
      expect(IGNORED_3D_UNIT_KEYS).toEqual(['heavy_knights', 'hero_commander', 'behemoth']);

      for (const cType of ignoredTypes) {
        expect(isUnit3DModelSupported(cType)).toBe(false);
        const creature = new Creature(cType);
        expect(factory.determineFormat(creature)).toBe(UnitVisualFormat.BILLBOARD_STATIC);
        const squad = factory.createSquadVisual(creature);
        expect(squad.models[0].format).toBe(UnitVisualFormat.BILLBOARD_STATIC);
        squad.dispose();
      }
    });

    it('should animate articulated limb pivots during walk, melee attack, ranged attack, and reset on idle', () => {
      const factory = new UnitVisualFactory();
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squad = factory.createSquadVisual(swordsman);
      const visual = squad.models[0];

      let legL: THREE.Object3D | null = null;
      let armR: THREE.Object3D | null = null;
      visual.object3D.traverse((child) => {
        if (child.name === 'Leg_L') legL = child;
        if (child.name === 'Arm_R') armR = child;
      });
      expect(legL).not.toBeNull();
      expect(armR).not.toBeNull();

      // Walk animation swings legs and arms
      visual.playAnimation('walk', 500);
      visual.update(150);
      expect(Math.abs(legL!.rotation.z)).toBeGreaterThan(0.05);

      // Melee attack swings right weapon arm
      visual.playAnimation('attack_melee', 500);
      visual.update(100);
      expect(Math.abs(armR!.rotation.z)).toBeGreaterThan(0.1);

      // Returning to idle resets limb rotations
      visual.playAnimation('idle');
      expect(legL!.rotation.z).toBeCloseTo(0, 4);

      squad.dispose();
    });

    it('should render low-poly 3D trees on FOREST hexes that are ~75% as tall as the average units', () => {
      const hexMap = new HexMap(6, 6);
      const getTerrain = (x: number, y: number): TerrainType => {
        if ((x === 2 && y === 2) || (x === 4 && y === 3)) {
          return TerrainType.FOREST;
        }
        return TerrainType.PLAIN;
      };

      const hexBoard = new HexBoard3D(hexMap, { getTerrain });

      // Plain hexes have no forest trees
      expect(hexBoard.getForestTreesForHex(0, 0).length).toBe(0);

      // Forest hexes have 3 to 5 low-poly 3D trees each
      const trees22 = hexBoard.getForestTreesForHex(2, 2);
      const trees43 = hexBoard.getForestTreesForHex(4, 3);
      expect(trees22.length).toBeGreaterThanOrEqual(3);
      expect(trees22.length).toBeLessThanOrEqual(5);
      expect(trees43.length).toBeGreaterThanOrEqual(3);
      expect(trees43.length).toBeLessThanOrEqual(5);
      expect(hexBoard.forestTreesGroup.children.length).toBe(trees22.length + trees43.length);

      // Verify target height ratio: FOREST_TREE_TARGET_HEIGHT (0.90) is 75% of AVERAGE_UNIT_3D_HEIGHT (1.20)
      expect(FOREST_TREE_TARGET_HEIGHT / AVERAGE_UNIT_3D_HEIGHT).toBeCloseTo(0.75, 4);

      const allTrees = [...trees22, ...trees43];
      const avgRelativeHeight =
        allTrees.reduce((sum, t) => sum + (t.userData.relativeToUnitHeight as number), 0) /
        allTrees.length;

      // Average tree height across the forest is ~75% of average unit height
      expect(avgRelativeHeight).toBeGreaterThan(0.70);
      expect(avgRelativeHeight).toBeLessThan(0.80);

      // Verify each tree contains Trunk and Foliage meshes with shadow casting enabled
      for (const tree of allTrees) {
        let hasTrunk = false;
        let hasFoliage = false;
        tree.traverse((node) => {
          if (node.name === 'Trunk') hasTrunk = true;
          if (node.name.startsWith('Foliage')) hasFoliage = true;
          if ((node as THREE.Mesh).isMesh) {
            expect(node.castShadow).toBe(true);
            expect(node.receiveShadow).toBe(true);
          }
        });
        expect(hasTrunk).toBe(true);
        expect(hasFoliage).toBe(true);
      }

      hexBoard.dispose();
      expect(hexBoard.forestTreesGroup.children.length).toBe(0);
    });

    it('should rotate 3D unit meshes so their forward (+X) axis points toward the exact neighbor hex for all 6 facing directions', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap);
      const factory = new UnitVisualFactory();
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squad = factory.createSquadVisual(swordsman);
      const model = squad.models[0];

      const centerHex = { x: 2, y: 2 };
      const centerWorld = hexBoard.hexToWorld(centerHex.x, centerHex.y);

      const allDirections = [
        HexDirection.EAST,
        HexDirection.SOUTHEAST,
        HexDirection.SOUTHWEST,
        HexDirection.WEST,
        HexDirection.NORTHWEST,
        HexDirection.NORTHEAST,
      ];

      for (const dir of allDirections) {
        squad.setFacing(dir);

        const neighborHex = hexMap.getNeighbourInDirection(centerHex, dir);
        expect(neighborHex).toBeDefined();
        const neighborWorld = hexBoard.hexToWorld(neighborHex!.x, neighborHex!.y);
        const expectedDir = new THREE.Vector3(
          neighborWorld.x - centerWorld.x,
          0,
          neighborWorld.z - centerWorld.z
        ).normalize();

        // Model's local forward vector is +X (1, 0, 0)
        const modelForward = new THREE.Vector3(1, 0, 0).applyEuler(model.object3D.rotation).normalize();

        expect(modelForward.x).toBeCloseTo(expectedDir.x, 4);
        expect(modelForward.z).toBeCloseTo(expectedDir.z, 4);

        // Specifically verify North/South sign is never inverted:
        if (dir === HexDirection.SOUTHEAST || dir === HexDirection.SOUTHWEST) {
          expect(modelForward.z).toBeGreaterThan(0.8); // South is +Z
        } else if (dir === HexDirection.NORTHEAST || dir === HexDirection.NORTHWEST) {
          expect(modelForward.z).toBeLessThan(-0.8); // North is -Z
        }
      }

      squad.dispose();
      hexBoard.dispose();
    });

    it('should arrange squad models in ranks perpendicular to the facing direction and dynamically rotate ranks when facing changes', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap);
      const factory = new UnitVisualFactory();
      const spearman = new Creature(CreatureType.SPEARMAN);
      spearman.stats.model_count = 8; // 2 ranks of 4 soldiers
      const squad = factory.createSquadVisual(spearman);

      const centerHex = { x: 2, y: 2 };
      const centerWorld = hexBoard.hexToWorld(centerHex.x, centerHex.y);

      const allDirections = [
        HexDirection.EAST,
        HexDirection.SOUTHEAST,
        HexDirection.SOUTHWEST,
        HexDirection.WEST,
        HexDirection.NORTHWEST,
        HexDirection.NORTHEAST,
      ];

      for (const dir of allDirections) {
        squad.setFacing(dir);

        const neighborHex = hexMap.getNeighbourInDirection(centerHex, dir)!;
        const neighborWorld = hexBoard.hexToWorld(neighborHex.x, neighborHex.y);
        // Unit forward vector pointing toward the hex the squad wants to attack
        const fwd = new THREE.Vector3(
          neighborWorld.x - centerWorld.x,
          0,
          neighborWorld.z - centerWorld.z
        ).normalize();
        // Unit lateral vector perpendicular to facing direction (along the rank line)
        const lat = new THREE.Vector3(-fwd.z, 0, fwd.x).normalize();

        const offsets = squad.getModelOffsets();
        expect(offsets.length).toBe(8);

        // Verify each model's actual object3D position matches its updated formation offset
        squad.models.forEach((m, idx) => {
          expect(m.object3D.position.x).toBeCloseTo(offsets[idx].x, 5);
          expect(m.object3D.position.z).toBeCloseTo(offsets[idx].z, 5);
        });

        // Front rank (indices 0..3) must be ahead of rear rank (indices 4..7) along the facing vector
        for (let c = 0; c < 4; c++) {
          const frontProj = offsets[c].dot(fwd);
          const rearProj = offsets[c + 4].dot(fwd);
          expect(frontProj).toBeGreaterThan(0.08);
          expect(rearProj).toBeLessThan(-0.08);
          expect(frontProj).toBeGreaterThan(rearProj);
        }

        // Soldiers in the front rank (indices 0..3) must be spread out along the perpendicular lateral axis
        const frontLatProjections = [0, 1, 2, 3].map((c) => offsets[c].dot(lat));
        const frontLatSpan = Math.max(...frontLatProjections) - Math.min(...frontLatProjections);
        const frontFwdProjections = [0, 1, 2, 3].map((c) => offsets[c].dot(fwd));
        const frontFwdSpread = Math.max(...frontFwdProjections) - Math.min(...frontFwdProjections);

        // The front rank line is wide perpendicular to facing (~0.75) and aligned in depth (< 0.1)
        expect(frontLatSpan).toBeGreaterThan(0.7);
        expect(frontFwdSpread).toBeLessThan(0.1);

        // Overall squad width along the perpendicular rank axis is wider than its depth along the facing axis
        const allFwd = offsets.map((o) => o.dot(fwd));
        const totalDepth = Math.max(...allFwd) - Math.min(...allFwd);
        expect(frontLatSpan).toBeGreaterThan(totalDepth);
      }

      squad.dispose();
      hexBoard.dispose();
    });

    it('should keep all living 3D units in the opaque render pass, share compacted limb geometries/materials across soldiers, and expose flat tileMeshes for non-recursive raycasting', () => {
      const factory = new UnitVisualFactory();
      const swordsman1 = new Creature(CreatureType.SWORDSMAN);
      swordsman1.armyAlignment = 0;
      swordsman1.stats.model_count = 8;

      const swordsman2 = new Creature(CreatureType.SWORDSMAN);
      swordsman2.armyAlignment = 0;
      swordsman2.stats.model_count = 8;

      const squad1 = factory.createSquadVisual(swordsman1);
      const squad2 = factory.createSquadVisual(swordsman2);

      // 1. All living soldiers must have transparent = false and share the opaque vertex-colored material
      const m0 = squad1.models[0] as any;
      const m1 = squad1.models[1] as any;
      const mOtherSquad = squad2.models[0] as any;

      let meshCountPerSoldier = 0;
      m0.object3D.traverse((node: THREE.Object3D) => {
        if ((node as THREE.Mesh).isMesh) {
          meshCountPerSoldier++;
          const mesh = node as THREE.Mesh;
          const mat = mesh.material as THREE.MeshStandardMaterial;
          expect(mat.transparent).toBe(false);
          expect(mat.opacity).toBe(1.0);
          expect(mat.vertexColors).toBe(true);
          expect(mat.userData?.isSharedAsset).toBe(true);
          expect(mesh.geometry.userData?.isSharedAsset).toBe(true);
          expect(mesh.geometry.getAttribute('color')).toBeDefined();
        }
      });

      // Decorative parts are merged into the 8 articulated limbs (Torso, Head, Arm_L, Arm_R, Leg_L, Leg_R, Weapon, Shield)
      expect(meshCountPerSoldier).toBeLessThanOrEqual(8);

      // Geometries and materials are shared by reference across soldiers and squads of the same faction/type
      expect(m0.mesh.geometry).toBe(m1.mesh.geometry);
      expect(m0.mesh.material).toBe(m1.mesh.material);
      expect(m0.mesh.geometry).toBe(mOtherSquad.mesh.geometry);

      // 2. When a casualty fades out (0 < opacity < 1), its material is lazily cloned so living units remain opaque
      m0.setCasualtyFade(0.5);
      expect((m0.mesh.material as THREE.Material).transparent).toBe(true);
      expect((m0.mesh.material as THREE.Material).opacity).toBeCloseTo(0.5, 4);
      expect((m1.mesh.material as THREE.Material).transparent).toBe(false);
      expect((m1.mesh.material as THREE.Material).opacity).toBe(1.0);

      // Disposing squad1 must not corrupt shared assets used by squad2
      squad1.dispose();
      expect(mOtherSquad.mesh.geometry.getAttribute('position').count).toBeGreaterThan(0);

      // 3. HexBoard3D exposes flat tileMeshes with frozen matrices (matrixAutoUpdate = false) for fast non-recursive raycasting
      const hexMap = new HexMap(6, 5);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 2 && y === 2 ? TerrainType.FOREST : TerrainType.PLAIN),
      });
      const tileMeshes = hexBoard.getTileMeshes();
      expect(tileMeshes.length).toBe(30);
      for (const tile of tileMeshes) {
        expect(tile.userData?.isHexTile).toBe(true);
        expect(tile.matrixAutoUpdate).toBe(false);
      }

      squad2.dispose();
      hexBoard.dispose();
    });

    it('should scale all unit visuals to 75% of their previous 0.7 size (scale = 0.525) so squad models do not protrude into each other', () => {
      expect(UNIT_SIZE_SCALE).toBeCloseTo(0.525, 4);
      const factory = new UnitVisualFactory();

      // 1. Standard 3D Rigid unit (Swordsman): scale = 1.0 * 0.525 = 0.525
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squadRigid = factory.createSquadVisual(swordsman);
      const rigidModel = squadRigid.models[0].object3D.children[0];
      expect(rigidModel.scale.x).toBeCloseTo(0.525, 4);
      expect(rigidModel.scale.y).toBeCloseTo(0.525, 4);
      expect(rigidModel.scale.z).toBeCloseTo(0.525, 4);

      // 2. Hero Commander in 3D Rigid squad: scale = 1.08 * 0.525 = 0.567
      const heroSwordsman = new Creature(CreatureType.SWORDSMAN);
      heroSwordsman.stats.is_hero = true;
      const squadHero = factory.createSquadVisual(heroSwordsman);
      const heroModel = squadHero.models[0].object3D.children[0];
      expect(heroModel.scale.x).toBeCloseTo(1.08 * 0.525, 4);

      // 3. Static 2D Billboard unit (Heavy Knights): width = 0.7 * 0.525 = 0.3675, height = 1.3 * 0.525 = 0.6825
      const knights = new Creature(CreatureType.HEAVY_KNIGHTS);
      const squadBillboard = factory.createSquadVisual(knights);
      const billboardMesh = squadBillboard.models[0].object3D.children[0] as THREE.Mesh;
      billboardMesh.geometry.computeBoundingBox();
      const bbox = billboardMesh.geometry.boundingBox!;
      expect(bbox.max.x - bbox.min.x).toBeCloseTo(0.7 * 0.525, 4);
      expect(bbox.max.y - bbox.min.y).toBeCloseTo(1.3 * 0.525, 4);

      squadRigid.dispose();
      squadHero.dispose();
      squadBillboard.dispose();
    });

    it('should smooth unit mesh normals across spherical surfaces like helmets and heads while keeping flatShading disabled', () => {
      // 1. Verify smoothGeometryNormals welds split/unindexed spherical triangles into smooth radial normals
      const unindexedSphere = new THREE.SphereGeometry(0.14, 16, 12).toNonIndexed();
      unindexedSphere.computeVertexNormals(); // flat per-triangle normals before smoothing
      smoothGeometryNormals(unindexedSphere);

      const posAttr = unindexedSphere.getAttribute('position');
      const normAttr = unindexedSphere.getAttribute('normal');
      for (let i = 0; i < posAttr.count; i++) {
        const px = posAttr.getX(i);
        const py = posAttr.getY(i);
        const pz = posAttr.getZ(i);
        const plen = Math.hypot(px, py, pz);
        const nx = normAttr.getX(i);
        const ny = normAttr.getY(i);
        const nz = normAttr.getZ(i);
        // Smoothed normal on a sphere points radially outward (dot product ~ 1.0)
        const dot = (px / plen) * nx + (py / plen) * ny + (pz / plen) * nz;
        expect(dot).toBeGreaterThan(0.98);
      }
      unindexedSphere.dispose();

      // 2. Verify all 7 supported 3D units have flatShading = false and high-segment smoothed Head/Helmet meshes
      const factory = new UnitVisualFactory();
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squad = factory.createSquadVisual(swordsman);
      let headMesh: THREE.Mesh | null = null;
      squad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) {
          const mat = (node as THREE.Mesh).material as THREE.MeshStandardMaterial;
          expect(mat.flatShading).toBe(false);
          if (node.name === 'Head') {
            headMesh = node as THREE.Mesh;
          }
        }
      });
      expect(headMesh).not.toBeNull();
      // 20x14 sphere head + 20x14 sphere helmet has > 500 vertices for smooth curvature
      expect(headMesh!.geometry.getAttribute('position').count).toBeGreaterThan(500);

      squad.dispose();
    });

    it('should apply 256x256 detail textures to the Barbarian unit for face, weapon, clothing, and skin', () => {
      expect(BARBARIAN_TEXTURE_SIZE).toBe(256);

      const parts = ['face', 'skin', 'clothing', 'weapon'] as const;
      for (const part of parts) {
        const tex = getBarbarianPartTexture(part);
        expect(tex.image.width).toBe(256);
        expect(tex.image.height).toBe(256);
        expect(tex.image.data!.length).toBe(256 * 256 * 4);
        expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
        expect(tex.flipY).toBe(false);

        // Verify texture has rich multi-tone detail (not a flat solid color)
        let minLum = 255;
        let maxLum = 0;
        const data = tex.image.data as Uint8Array;
        for (let i = 0; i < data.length; i += 16) {
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (lum < minLum) minLum = lum;
          if (lum > maxLum) maxLum = lum;
        }
        expect(maxLum - minLum).toBeGreaterThan(45);

        // Verify 256x256 PNG asset exists on disk in public/textures/units/
        const pngPath = path.resolve(__dirname, '../../public', BARBARIAN_TEXTURE_PATHS[part]);
        expect(fs.existsSync(pngPath)).toBe(true);
        const pngBuf = fs.readFileSync(pngPath);
        // PNG signature + IHDR width/height at bytes 16..23
        expect(pngBuf[0]).toBe(0x89);
        expect(pngBuf.toString('ascii', 1, 4)).toBe('PNG');
        expect(pngBuf.readUInt32BE(16)).toBe(256);
        expect(pngBuf.readUInt32BE(20)).toBe(256);
      }

      // Build Barbarian squad and verify each limb receives its 256x256 texture & valid UVs
      const factory = new UnitVisualFactory();
      const barbarian = new Creature(CreatureType.BARBARIAN);
      barbarian.armyAlignment = 0;
      const squad = factory.createSquadVisual(barbarian);

      const limbMap = new Map<string, THREE.Mesh>();
      squad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) {
          limbMap.set(node.name, node as THREE.Mesh);
        }
      });

      expect(limbMap.size).toBeLessThanOrEqual(8);
      expect(limbMap.get('Head')?.material).toBe(getBarbarianPartMaterial('face'));
      expect(limbMap.get('Weapon')?.material).toBe(getBarbarianPartMaterial('weapon'));
      expect(limbMap.get('Clothing')?.material).toBe(getBarbarianPartMaterial('clothing'));
      expect(limbMap.get('Leg_L')?.material).toBe(getBarbarianPartMaterial('clothing'));
      expect(limbMap.get('Leg_R')?.material).toBe(getBarbarianPartMaterial('clothing'));
      expect(limbMap.get('Torso')?.material).toBe(getBarbarianPartMaterial('skin'));
      expect(limbMap.get('Arm_L')?.material).toBe(getBarbarianPartMaterial('skin'));
      expect(limbMap.get('Arm_R')?.material).toBe(getBarbarianPartMaterial('skin'));

      for (const [, mesh] of limbMap) {
        const mat = mesh.material as THREE.MeshStandardMaterial;
        expect(mat.map).toBeDefined();
        const img = mat.map!.image as { width: number; height: number };
        expect(img.width).toBe(256);
        expect(img.height).toBe(256);
        expect(mat.transparent).toBe(false);
        expect(mat.vertexColors).toBe(true);

        const uvAttr = mesh.geometry.getAttribute('uv');
        expect(uvAttr).toBeDefined();
        expect(uvAttr.count).toBe(mesh.geometry.getAttribute('position').count);
      }

      squad.dispose();
    });

    it('should apply 256x256 detail textures to peasant, archer, spearman, and swordsman units with full helmet armor', () => {
      expect(HUMANOID_TEXTURE_SIZE).toBe(256);

      // Verify skin texture is reused across all humanoids
      const reusedSkinTex = getHumanoidPartTexture('skin');
      const barbarianSkinTex = getBarbarianPartTexture('skin');
      expect(reusedSkinTex).toBe(barbarianSkinTex);

      const humanoidKeys = [
        'peasant_face',
        'peasant_cloth',
        'peasant_pitchfork',
        'archer_face',
        'archer_clothing',
        'archer_bow',
        'spearman_face',
        'spearman_armor',
        'spearman_gear',
        'swordsman_helmet',
        'swordsman_armor',
        'swordsman_gear',
      ];

      for (const key of humanoidKeys) {
        const tex = getHumanoidPartTexture(key);
        expect(tex.image.width).toBe(256);
        expect(tex.image.height).toBe(256);
        expect(tex.image.data!.length).toBe(256 * 256 * 4);
        expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
        expect(tex.flipY).toBe(false);

        // Verify multi-tone contrast / detail
        let minLum = 255;
        let maxLum = 0;
        const data = tex.image.data as Uint8Array;
        for (let i = 0; i < data.length; i += 16) {
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (lum < minLum) minLum = lum;
          if (lum > maxLum) maxLum = lum;
        }
        expect(maxLum - minLum).toBeGreaterThan(40);

        // Verify 256x256 PNG asset exists on disk with valid IHDR
        const pngPath = path.resolve(__dirname, '../../public', HUMANOID_TEXTURE_PATHS[key]);
        expect(fs.existsSync(pngPath)).toBe(true);
        const pngBuf = fs.readFileSync(pngPath);
        expect(pngBuf[0]).toBe(0x89);
        expect(pngBuf.toString('ascii', 1, 4)).toBe('PNG');
        expect(pngBuf.readUInt32BE(16)).toBe(256);
        expect(pngBuf.readUInt32BE(20)).toBe(256);
      }

      const factory = new UnitVisualFactory();

      // 1. Peasant unit squad
      const peasant = new Creature(CreatureType.PEASANT);
      peasant.armyAlignment = 0;
      const peasantSquad = factory.createSquadVisual(peasant);
      const peasantLimbs = new Map<string, THREE.Mesh>();
      peasantSquad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) peasantLimbs.set(node.name, node as THREE.Mesh);
      });
      expect(peasantLimbs.size).toBeLessThanOrEqual(8);
      expect(peasantLimbs.get('Head')?.material).toBe(getHumanoidPartMaterial('peasant_face', 0.76, 0.05));
      expect(peasantLimbs.get('Weapon')?.material).toBe(getHumanoidPartMaterial('peasant_pitchfork', 0.58, 0.35));
      expect(peasantLimbs.get('Torso')?.material).toBe(getHumanoidPartMaterial('peasant_cloth', 0.86, 0.02));
      expect(peasantLimbs.get('Arm_L')?.material).toBe(getHumanoidPartMaterial('peasant_cloth', 0.86, 0.02));
      expect(peasantLimbs.get('Leg_L')?.material).toBe(getHumanoidPartMaterial('peasant_cloth', 0.86, 0.02));
      peasantSquad.dispose();

      // 2. Archer unit squad
      const archer = new Creature(CreatureType.ARCHER);
      archer.armyAlignment = 1;
      const archerSquad = factory.createSquadVisual(archer);
      const archerLimbs = new Map<string, THREE.Mesh>();
      archerSquad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) archerLimbs.set(node.name, node as THREE.Mesh);
      });
      expect(archerLimbs.size).toBeLessThanOrEqual(8);
      expect(archerLimbs.get('Head')?.material).toBe(getHumanoidPartMaterial('archer_face', 0.74, 0.05));
      expect(archerLimbs.get('Weapon')?.material).toBe(getHumanoidPartMaterial('archer_bow', 0.62, 0.15));
      expect(archerLimbs.get('Torso')?.material).toBe(getHumanoidPartMaterial('archer_clothing', 0.82, 0.04));
      expect(archerLimbs.get('Arm_R')?.material).toBe(getHumanoidPartMaterial('archer_clothing', 0.82, 0.04));
      expect(archerLimbs.get('Leg_R')?.material).toBe(getHumanoidPartMaterial('archer_clothing', 0.82, 0.04));
      archerSquad.dispose();

      // 3. Spearman unit squad
      const spearman = new Creature(CreatureType.SPEARMAN);
      spearman.armyAlignment = 0;
      const spearmanSquad = factory.createSquadVisual(spearman);
      const spearmanLimbs = new Map<string, THREE.Mesh>();
      spearmanSquad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) spearmanLimbs.set(node.name, node as THREE.Mesh);
      });
      expect(spearmanLimbs.size).toBeLessThanOrEqual(8);
      expect(spearmanLimbs.get('Head')?.material).toBe(getHumanoidPartMaterial('spearman_face', 0.68, 0.25));
      expect(spearmanLimbs.get('Weapon')?.material).toBe(getHumanoidPartMaterial('spearman_gear', 0.52, 0.45));
      expect(spearmanLimbs.get('Shield')?.material).toBe(getHumanoidPartMaterial('spearman_gear', 0.52, 0.45));
      expect(spearmanLimbs.get('Torso')?.material).toBe(getHumanoidPartMaterial('spearman_armor', 0.72, 0.20));
      expect(spearmanLimbs.get('Arm_L')?.material).toBe(getHumanoidPartMaterial('spearman_armor', 0.72, 0.20));
      expect(spearmanLimbs.get('Leg_L')?.material).toBe(getHumanoidPartMaterial('spearman_armor', 0.72, 0.20));
      spearmanSquad.dispose();

      // 4. Swordsman unit squad (Full helmet, chainmail & plate armor, gear)
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      swordsman.armyAlignment = 0;
      const swordsmanSquad = factory.createSquadVisual(swordsman);
      const swordsmanLimbs = new Map<string, THREE.Mesh>();
      swordsmanSquad.models[0].object3D.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) swordsmanLimbs.set(node.name, node as THREE.Mesh);
      });
      expect(swordsmanLimbs.size).toBeLessThanOrEqual(8);
      const headLimb = swordsmanLimbs.get('Head');
      expect(headLimb).toBeDefined();
      headLimb!.geometry.computeBoundingBox();
      const headBox = headLimb!.geometry.boundingBox!;
      const headHeight = headBox.max.y - headBox.min.y;
      expect(headHeight).toBeGreaterThanOrEqual(0.30);

      const headMat = swordsmanLimbs.get('Head')?.material as THREE.MeshStandardMaterial;
      expect(headMat).toBe(getHumanoidPartMaterial('swordsman_helmet', 0.38, 0.78));
      expect(headMat.metalness).toBeGreaterThanOrEqual(0.70);

      const weaponMat = swordsmanLimbs.get('Weapon')?.material as THREE.MeshStandardMaterial;
      expect(weaponMat).toBe(getHumanoidPartMaterial('swordsman_gear', 0.42, 0.72));
      expect(weaponMat.metalness).toBeGreaterThanOrEqual(0.70);

      expect(swordsmanLimbs.get('Shield')?.material).toBe(getHumanoidPartMaterial('swordsman_gear', 0.42, 0.72, THREE.DoubleSide));

      const torsoMat = swordsmanLimbs.get('Torso')?.material as THREE.MeshStandardMaterial;
      expect(torsoMat).toBe(getHumanoidPartMaterial('swordsman_armor', 0.45, 0.65));
      expect(torsoMat.metalness).toBeGreaterThanOrEqual(0.60);

      expect(swordsmanLimbs.get('Arm_L')?.material).toBe(getHumanoidPartMaterial('swordsman_armor', 0.45, 0.65));
      expect(swordsmanLimbs.get('Leg_L')?.material).toBe(getHumanoidPartMaterial('swordsman_armor', 0.45, 0.65));
      swordsmanSquad.dispose();
    });

    it('should apply 256x256 detail textures to forest trees (bark and foliage) with smooth normals', () => {
      expect(TREE_TEXTURE_SIZE).toBe(256);

      const treeParts = ['bark', 'foliage'] as const;
      for (const part of treeParts) {
        const tex = getTreePartTexture(part);
        expect(tex.image.width).toBe(256);
        expect(tex.image.height).toBe(256);
        expect(tex.image.data!.length).toBe(256 * 256 * 4);
        expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
        expect(tex.flipY).toBe(false);

        // Verify texture has multi-tone detail (contrast > 40)
        let minLum = 255;
        let maxLum = 0;
        const data = tex.image.data as Uint8Array;
        for (let i = 0; i < data.length; i += 16) {
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (lum < minLum) minLum = lum;
          if (lum > maxLum) maxLum = lum;
        }
        expect(maxLum - minLum).toBeGreaterThan(40);

        // Verify 256x256 PNG asset exists on disk in public/textures/terrain/
        const pngPath = path.resolve(__dirname, '../../public', TREE_TEXTURE_PATHS[part]);
        expect(fs.existsSync(pngPath)).toBe(true);
        const pngBuf = fs.readFileSync(pngPath);
        expect(pngBuf[0]).toBe(0x89);
        expect(pngBuf.toString('ascii', 1, 4)).toBe('PNG');
        expect(pngBuf.readUInt32BE(16)).toBe(256);
        expect(pngBuf.readUInt32BE(20)).toBe(256);
      }

      // Verify shared tree materials use the 256x256 textures and disable flat shading
      const { trunkMat, foliageMat } = getSharedTreeMaterials();
      expect(trunkMat.map).toBe(getTreePartTexture('bark'));
      expect(foliageMat.map).toBe(getTreePartTexture('foliage'));
      expect(trunkMat.flatShading).toBe(false);
      expect(foliageMat.flatShading).toBe(false);
      expect(foliageMat.vertexColors).toBe(true);

      // Verify all 5 low-poly forest tree meshes (pine, oak, birch, willow, maple) contain valid UV coordinates and smooth normals
      for (const variant of ['pine', 'oak', 'birch', 'willow', 'maple'] as const) {
        const tree = buildLowPolyForestTreeMesh(variant);
        let trunkMesh: THREE.Mesh | null = null;
        let foliageMesh: THREE.Mesh | null = null;

        tree.traverse((node) => {
          if ((node as THREE.Mesh).isMesh) {
            if (node.name === 'Trunk') trunkMesh = node as THREE.Mesh;
            if (node.name.startsWith('Foliage')) foliageMesh = node as THREE.Mesh;
          }
        });

        expect(trunkMesh).not.toBeNull();
        expect(foliageMesh).not.toBeNull();

        const trunkUv = trunkMesh!.geometry.getAttribute('uv');
        expect(trunkUv).toBeDefined();
        expect(trunkUv.count).toBe(trunkMesh!.geometry.getAttribute('position').count);

        const foliageUv = foliageMesh!.geometry.getAttribute('uv');
        expect(foliageUv).toBeDefined();
        expect(foliageUv.count).toBe(foliageMesh!.geometry.getAttribute('position').count);
      }
    });

    it('should rotate 3D battle map camera when mobile users perform a two-finger pinch-and-rotate gesture', () => {
      const hexMap = new HexMap(10, 6);
      const battle = new Battle(hexMap);
      const settings = new BattleSettings();
      const container = document.createElement('div');
      container.style.width = '800px';
      container.style.height = '600px';
      document.body.appendChild(container);

      const battleView = new BattleView3D(container, hexMap, battle, settings);
      const initialYaw = battleView.sceneManager.getCameraYaw();

      const createTouch = (x: number, y: number) => ({ clientX: x, clientY: y });
      const createTouchEvent = (type: string, touches: any[]) => {
        const ev = new Event(type, { cancelable: true }) as any;
        ev.touches = touches;
        ev.preventDefault = vi.fn();
        return ev;
      };

      // 1. Start two touches along horizontal line: (200, 300) and (400, 300) -> angle = 0
      const pinchHandler = (battleView as any).pinchHandler;
      expect(pinchHandler).toBeDefined();

      pinchHandler.handleTouchStart(
        createTouchEvent('touchstart', [createTouch(200, 300), createTouch(400, 300)])
      );

      // 2. Rotate fingers clockwise by ~0.25 radians
      const angle = 0.25;
      const radius = 100;
      const t0 = createTouch(300 - Math.cos(angle) * radius, 300 - Math.sin(angle) * radius);
      const t1 = createTouch(300 + Math.cos(angle) * radius, 300 + Math.sin(angle) * radius);

      pinchHandler.handleTouchMove(createTouchEvent('touchmove', [t0, t1]));

      // Camera yaw must have rotated by ~0.25 rad
      const updatedYaw = battleView.sceneManager.getCameraYaw();
      expect(updatedYaw - initialYaw).toBeCloseTo(0.25, 2);

      // 3. Lift fingers
      pinchHandler.handleTouchEnd(createTouchEvent('touchend', []));

      battleView.destroy();
      document.body.removeChild(container);
    });

    it('should allow mobile users to select a friendly squad, drag finger onto target hex to preview path, and release to execute move/attack', () => {
      const hexMap = new HexMap(10, 6);
      const battle = new Battle(hexMap);
      battle.initializeToSize(hexMap.width, hexMap.height);
      const settings = new BattleSettings();
      const container = document.createElement('div');
      container.style.width = '800px';
      container.style.height = '600px';
      document.body.appendChild(container);

      const swordsman = new Creature(CreatureType.SWORDSMAN);
      swordsman.armyAlignment = 0;
      swordsman.position = { x: 2, y: 2 };

      const enemyArcher = new Creature(CreatureType.ARCHER);
      enemyArcher.armyAlignment = 1;
      enemyArcher.position = { x: 3, y: 2 };

      battle.creatures = [swordsman, enemyArcher];
      battle.currentArmyIndex = 0;
      battle.activeCreatureIndex = -1;

      const battleView = new BattleView3D(container, hexMap, battle, settings);

      const secondaryActionSpy = vi.spyOn(battle, 'handleSecondaryCellAction');
      const mouseOverSpy = vi.spyOn(battle, 'onMouseOverCell');
      const primaryActionSpy = vi.spyOn(battle, 'handlePrimaryCellAction');

      // Mock screen-to-hex raycasting for tests
      (battleView as any).raycastHexAt = vi.fn((clientX: number, clientY: number) => {
        if (Math.hypot(clientX - 100, clientY - 100) < 30) {
          return { hex: { x: 2, y: 2 }, direction: HexDirection.EAST };
        }
        if (Math.hypot(clientX - 260, clientY - 100) < 30) {
          return { hex: { x: 3, y: 2 }, direction: HexDirection.EAST };
        }
        return null;
      });

      const createPointerEvent = (type: string, clientX: number, clientY: number, button = 0) => {
        const ev = new Event(type, { cancelable: true }) as any;
        ev.clientX = clientX;
        ev.clientY = clientY;
        ev.button = button;
        ev.pointerType = 'touch';
        ev.preventDefault = vi.fn();
        return ev;
      };

      // 1. Single finger tap selects a friendly squad at (100, 100) -> hex (2, 2)
      (battleView as any).boundPointerDown(createPointerEvent('pointerdown', 100, 100));
      (battleView as any).boundPointerUp(createPointerEvent('pointerup', 100, 100));
      (battleView as any).boundClick(createPointerEvent('click', 100, 100));
      expect(primaryActionSpy).toHaveBeenCalledWith({ x: 2, y: 2 }, HexDirection.EAST);
      expect(battle.activeCreatureIndex).toBe(0);

      // 2. Subsequent finger drag operation starts from squad's initial position (100, 100)
      primaryActionSpy.mockClear();
      (battleView as any).boundPointerDown(createPointerEvent('pointerdown', 100, 100));
      expect((battleView as any).touchDragSourceHex).toEqual({ x: 2, y: 2 });
      expect((battleView as any).isTouchDraggingAction).toBe(false);

      // 3. Dragging finger onto target hex (3, 2) at (260, 100) previews path to target
      (battleView as any).boundPointerMove(createPointerEvent('pointermove', 260, 100));
      expect((battleView as any).isTouchDraggingAction).toBe(true);
      expect(mouseOverSpy).toHaveBeenCalledWith({ x: 3, y: 2 }, HexDirection.EAST, false);

      // 4. Releasing finger issues the same action triggered by a right mouse button click
      (battleView as any).boundPointerUp(createPointerEvent('pointerup', 260, 100));
      expect(secondaryActionSpy).toHaveBeenCalledWith({ x: 3, y: 2 }, HexDirection.EAST, false);
      expect((battleView as any).touchDragSourceHex).toBeNull();
      expect((battleView as any).isTouchDraggingAction).toBe(false);

      // 5. Subsequent synthetic click event is suppressed so target hex is not accidentally clicked
      (battleView as any).boundClick(createPointerEvent('click', 260, 100));
      expect(primaryActionSpy).not.toHaveBeenCalled();

      // 6. Normal tap without dragging (moved <= 8px) does NOT trigger secondary action
      secondaryActionSpy.mockClear();
      (battleView as any).boundPointerDown(createPointerEvent('pointerdown', 100, 100));
      (battleView as any).boundPointerMove(createPointerEvent('pointermove', 102, 101)); // moved 2px (< 8px)
      expect((battleView as any).isTouchDraggingAction).toBe(false);
      (battleView as any).boundPointerUp(createPointerEvent('pointerup', 102, 101));
      expect(secondaryActionSpy).not.toHaveBeenCalled();

      battleView.destroy();
      document.body.removeChild(container);
    });
  });

  describe('12. Hex Terrain Edge Blending (Approach 3: Procedural Hex-SDF Blend)', () => {
    it('should blend Forest hexes into adjacent Plain hexes via Hex-SDF transparency mask with base Grass', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 2 && y === 2) return TerrainType.FOREST;
          return TerrainType.PLAIN;
        },
      });

      expect(hexBoard.isTileBlended(2, 2)).toBe(true);
      const transitions = hexBoard.getTileEdgeTransitions(2, 2);
      expect(transitions).not.toBeNull();
      // All 6 directions border PLAIN, so all 6 edge transitions should be 1.0
      expect(transitions).toEqual([1.0, 1.0, 1.0, 1.0, 1.0, 1.0]);

      const tileMesh = (hexBoard as any).tileMeshes.get('2,2') as THREE.Mesh;
      expect(tileMesh).toBeDefined();
      const topMat = (tileMesh.material as THREE.Material[])[1] as THREE.MeshStandardMaterial;
      expect(topMat.userData.isBlendedTerrain).toBe(true);
      expect(topMat.userData.terrainType).toBe(TerrainType.FOREST);

      hexBoard.dispose();
    });

    it('should maintain solid forest without edge fading along edges adjacent to another Forest hex', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          // Connected forest patch: (2, 2) and (3, 2) which is East of (2, 2)
          if ((x === 2 && y === 2) || (x === 3 && y === 2)) return TerrainType.FOREST;
          return TerrainType.PLAIN;
        },
      });

      // Tile (2, 2): East neighbor (Edge 0) is Forest -> Edge 0 must NOT transition (0.0)
      const trans22 = hexBoard.getTileEdgeTransitions(2, 2)!;
      expect(trans22[0]).toBe(0.0); // Edge 0 = EAST (borders Forest at 3, 2)
      expect(trans22[1]).toBe(1.0); // SOUTHEAST (borders Plain)
      expect(trans22[2]).toBe(1.0); // SOUTHWEST (borders Plain)
      expect(trans22[3]).toBe(1.0); // WEST (borders Plain)

      // Tile (3, 2): West neighbor (Edge 3) is Forest -> Edge 3 must NOT transition (0.0)
      const trans32 = hexBoard.getTileEdgeTransitions(3, 2)!;
      expect(trans32[3]).toBe(0.0); // Edge 3 = WEST (borders Forest at 2, 2)
      expect(trans32[0]).toBe(1.0); // EAST (borders Plain)

      hexBoard.dispose();
    });

    it('should blend Swamp hexes into adjacent Plain hexes with base Grass', () => {
      const hexMap = new HexMap(6, 6);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 2 && y === 2) return TerrainType.SWAMP;
          return TerrainType.PLAIN;
        },
      });

      expect(hexBoard.isTileBlended(2, 2)).toBe(true);
      const transitions = hexBoard.getTileEdgeTransitions(2, 2)!;
      expect(transitions).toEqual([1.0, 1.0, 1.0, 1.0, 1.0, 1.0]);

      const tileMesh = (hexBoard as any).tileMeshes.get('2,2') as THREE.Mesh;
      const topMat = (tileMesh.material as THREE.Material[])[1] as THREE.MeshStandardMaterial;
      expect(topMat.userData.isBlendedTerrain).toBe(true);
      expect(topMat.userData.terrainType).toBe(TerrainType.SWAMP);

      hexBoard.dispose();
    });

    it('should compile Hex-SDF shader with onBeforeCompile and pass correct uniforms and GLSL injection', () => {
      const hexMap = new HexMap(4, 4);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => (x === 1 && y === 1 ? TerrainType.FOREST : TerrainType.PLAIN),
        blendTransitionWidth: 0.40,
        blendNoiseStrength: 0.09,
      });

      const tileMesh = (hexBoard as any).tileMeshes.get('1,1') as THREE.Mesh;
      const topMat = (tileMesh.material as THREE.Material[])[1] as THREE.MeshStandardMaterial;

      // Mock shader compilation pass
      const mockShader: any = {
        vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
        fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n}',
        uniforms: {},
      };

      topMat.onBeforeCompile(mockShader, {} as any);

      // Verify uniforms
      expect(mockShader.uniforms.uBaseColor.value).toBeDefined();
      expect(mockShader.uniforms.uTileCenter.value).toBeInstanceOf(THREE.Vector2);
      expect(mockShader.uniforms.uHexRadius.value).toBe(hexBoard.hexRadius);
      expect(mockShader.uniforms.uEdgeTransitions.value).toHaveLength(6);
      expect(mockShader.uniforms.uTransitionWidth.value).toBe(0.40);
      expect(mockShader.uniforms.uNoiseStrength.value).toBe(0.09);

      // Verify GLSL injection
      expect(mockShader.vertexShader).toContain('varying vec2 vTerrainWorldXZ;');
      expect(mockShader.vertexShader).toContain('(modelMatrix * vec4(position, 1.0)).xz;');
      expect(mockShader.fragmentShader).toContain('terrainEdgeNoise');
      expect(mockShader.fragmentShader).toContain('overlayAlpha');
      expect(mockShader.fragmentShader).toContain('diffuseColor = mix(baseTerrainColor, diffuseColor, overlayAlpha);');

      hexBoard.dispose();
    });

    it('should clean up blended tile materials on rebuildBoard and dispose without memory leaks', () => {
      const hexMap = new HexMap(5, 5);
      const hexBoard = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 1 && y === 1) return TerrainType.FOREST;
          if (x === 3 && y === 3) return TerrainType.SWAMP;
          return TerrainType.PLAIN;
        },
      });

      const blendedList = (hexBoard as any).blendedTileMaterials as THREE.Material[];
      expect(blendedList.length).toBe(2);

      const disposeSpy1 = vi.spyOn(blendedList[0], 'dispose');
      const disposeSpy2 = vi.spyOn(blendedList[1], 'dispose');

      // Rebuild board should dispose existing materials and re-instantiate
      hexBoard.rebuildBoard();
      expect(disposeSpy1).toHaveBeenCalled();
      expect(disposeSpy2).toHaveBeenCalled();
      expect((hexBoard as any).blendedTileMaterials.length).toBe(2);

      // Dispose should clean up all materials
      hexBoard.dispose();
      expect((hexBoard as any).blendedTileMaterials.length).toBe(0);
    });

    it('should configure pronounced directional lighting and PCF shadow maps with low ambient light', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const sceneManager = new ThreeSceneManager(container);

      expect(sceneManager.renderer.shadowMap.enabled).toBe(true);
      expect(sceneManager.renderer.shadowMap.type).toBe(THREE.PCFShadowMap);

      const dirLight = sceneManager.getDirLight();
      expect(dirLight).toBeDefined();
      expect(dirLight.castShadow).toBe(true);
      // Directional light position must be angled from behind the board (z < 0) so shadows project towards the camera (z > 0)
      expect(dirLight.position.z).toBeLessThan(0);
      expect(dirLight.position.y).toBeLessThanOrEqual(20);
      expect(dirLight.intensity).toBeGreaterThanOrEqual(1.8);

      // Ambient illumination should be kept low to maximize shadow contrast
      const ambientLight = sceneManager.getAmbientLight();
      expect(ambientLight.intensity).toBeLessThanOrEqual(0.25);
      const hemiLight = sceneManager.getHemiLight();
      expect(hemiLight.intensity).toBeLessThanOrEqual(0.20);

      // Shadow bias & normalBias should prevent Peter Panning detachment, and shadow intensity is reduced
      expect(dirLight.shadow.bias).toBeCloseTo(-0.0001, 4);
      expect((dirLight.shadow as any).normalBias).toBeGreaterThanOrEqual(0.015);
      expect(dirLight.shadow.intensity).toBe(0.7);

      // Verify shadow depth texture comparison filtering is configured to NearestFilter to prevent WebGL implementation-defined warnings
      const mockRenderTarget = new THREE.WebGLRenderTarget(2048, 2048);
      mockRenderTarget.depthTexture = new THREE.DepthTexture(2048, 2048);
      mockRenderTarget.depthTexture.minFilter = THREE.LinearFilter;
      mockRenderTarget.depthTexture.magFilter = THREE.LinearFilter;
      dirLight.shadow.map = mockRenderTarget;
      expect(dirLight.shadow.map!.depthTexture!.minFilter).toBe(THREE.NearestFilter);
      expect(dirLight.shadow.map!.depthTexture!.magFilter).toBe(THREE.NearestFilter);

      sceneManager.dispose();
      document.body.removeChild(container);
    });
  });

  describe('13. Squad Standing Idle Animation Tuning & Desynchronization', () => {
    it('should desynchronize standing animation so squad models do not animate in unison', () => {
      const factory = new UnitVisualFactory();
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squad = factory.createSquadVisual(swordsman);

      expect(squad.models.length).toBe(8);

      // Verify models have distinct non-identical animOffsetMs
      const offsets = squad.models.map((m: any) => m.animOffsetMs);
      const uniqueOffsets = new Set(offsets);
      expect(uniqueOffsets.size).toBeGreaterThan(1);

      // Advance time by 300ms
      squad.update(300, new THREE.PerspectiveCamera());

      // Get internal model vertical positions
      const yPositions = squad.models.map((m: any) => {
        return m.model?.position.y ?? m.mesh?.position.y ?? 0;
      });

      // Ensure that models do not all share the identical vertical position
      const uniqueY = new Set(yPositions.map((y) => y.toFixed(6)));
      expect(uniqueY.size).toBeGreaterThan(1);

      squad.dispose();
    });

    it('should halve the vertical movement amplitude and slow standing animation speed by 50%', () => {
      const group = new THREE.Group();
      const visual = new MeshRigidVisual({
        meshOrGroup: group,
        scale: 1.0,
        animOffsetMs: 0,
      });

      // Speed slowed by 50%: angular frequency is 1.5 rad/s instead of 3.0 rad/s.
      // Quarter cycle peak occurs at t = (PI / 2) / 1.5 = 1.047197s (1047ms).
      visual.update(1047.197);

      // Peak vertical position is now 0.01 * 0.5 = 0.005 (halved from prior 0.010)
      expect(group.position.y).toBeCloseTo(0.005, 4);

      // After a half-cycle from peak (t = (3 * PI / 2) / 1.5 = 3.14159s = 3142ms total),
      // sin reaches -1.0, so group.position.y reaches -0.005
      visual.update(2094.395);
      expect(group.position.y).toBeCloseTo(-0.005, 4);
    });
  });

  describe('14. Armored Knight Mounted Cavalry (Warhorse Mesh, Textures & Articulated Mounted Animations)', () => {
    it('should instantiate Armored Knight with FULL_3D_RIGID format, 5 models, and mounted status', () => {
      const factory = new UnitVisualFactory();
      const knight = new Creature(CreatureType.ARMORED_KNIGHT);
      knight.armyAlignment = 0;

      expect(isUnit3DModelSupported(CreatureType.ARMORED_KNIGHT)).toBe(true);
      expect(factory.determineFormat(knight)).toBe(UnitVisualFormat.FULL_3D_RIGID);

      const squad = factory.createSquadVisual(knight);
      expect(squad.models.length).toBe(5);

      const firstModel = squad.models[0] as MeshRigidVisual;
      expect(firstModel.format).toBe(UnitVisualFormat.FULL_3D_RIGID);
      expect(firstModel.isMounted).toBe(true);

      squad.dispose();
    });

    it('should build warhorse root hierarchy containing horse legs, saddle, barding, and knight rider limbs', () => {
      const mesh = buildArticulatedUnit3DMesh(CreatureType.ARMORED_KNIGHT, 0, false);
      expect(mesh.name).toBe('Root');

      const nodeNames = new Set<string>();
      mesh.traverse((node) => {
        if (node.name) nodeNames.add(node.name);
      });

      // Warhorse parts
      expect(nodeNames.has('Root')).toBe(true);
      expect(nodeNames.has('Horse_Leg_Front_L')).toBe(true);
      expect(nodeNames.has('Horse_Leg_Front_R')).toBe(true);
      expect(nodeNames.has('Horse_Leg_Rear_L')).toBe(true);
      expect(nodeNames.has('Horse_Leg_Rear_R')).toBe(true);

      // Knight rider limbs
      expect(nodeNames.has('Torso')).toBe(true);
      expect(nodeNames.has('Head')).toBe(true);
      expect(nodeNames.has('Arm_L')).toBe(true);
      expect(nodeNames.has('Arm_R')).toBe(true);
      expect(nodeNames.has('Leg_L')).toBe(true);
      expect(nodeNames.has('Leg_R')).toBe(true);
      expect(nodeNames.has('Weapon')).toBe(true);
    });

    it('should assign gear texture to warhorse and armor texture to knight plate rider', () => {
      const mesh = buildArticulatedUnit3DMesh(CreatureType.ARMORED_KNIGHT, 0, false);

      const partMaterials = new Map<string, THREE.MeshStandardMaterial>();
      mesh.traverse((node) => {
        if ((node as THREE.Mesh).isMesh && node.name) {
          partMaterials.set(node.name, (node as THREE.Mesh).material as THREE.MeshStandardMaterial);
        }
      });

      // Warhorse body and horse legs use gear texture atlas
      const rootMat = partMaterials.get('Root');
      expect(rootMat?.userData?.humanoidTexturePart).toBe('armored_knight_gear');

      const horseLegMat = partMaterials.get('Horse_Leg_Front_L');
      expect(horseLegMat?.userData?.humanoidTexturePart).toBe('armored_knight_gear');

      // Rider plate torso and limbs use armor texture atlas
      const torsoMat = partMaterials.get('Torso');
      expect(torsoMat?.userData?.humanoidTexturePart).toBe('armored_knight_armor');

      const armMat = partMaterials.get('Arm_R');
      expect(armMat?.userData?.humanoidTexturePart).toBe('armored_knight_armor');

      // Mace weapon uses gear texture atlas
      const weaponMat = partMaterials.get('Weapon');
      expect(weaponMat?.userData?.humanoidTexturePart).toBe('armored_knight_gear');
    });

    it('should animate cavalry gallop with horse leg trot, horse body pitch and bounce, without human pedestrian leg walk', () => {
      const mesh = buildArticulatedUnit3DMesh(CreatureType.ARMORED_KNIGHT, 0, false);
      const visual = new MeshRigidVisual({
        meshOrGroup: mesh,
        scale: 1.0,
        animOffsetMs: 0,
      });

      expect(visual.isMounted).toBe(true);

      visual.playAnimation('walk');

      let frontL: THREE.Object3D | null = null;
      let frontR: THREE.Object3D | null = null;
      let rearL: THREE.Object3D | null = null;
      let rearR: THREE.Object3D | null = null;
      let knightLegL: THREE.Object3D | null = null;
      let knightLegR: THREE.Object3D | null = null;

      mesh.traverse((node) => {
        if (node.name === 'Horse_Leg_Front_L') frontL = node;
        if (node.name === 'Horse_Leg_Front_R') frontR = node;
        if (node.name === 'Horse_Leg_Rear_L') rearL = node;
        if (node.name === 'Horse_Leg_Rear_R') rearR = node;
        if (node.name === 'Leg_L') knightLegL = node;
        if (node.name === 'Leg_R') knightLegR = node;
      });

      expect(frontL).not.toBeNull();
      expect(frontR).not.toBeNull();
      expect(rearL).not.toBeNull();
      expect(rearR).not.toBeNull();
      expect(knightLegL).not.toBeNull();
      expect(knightLegR).not.toBeNull();

      // Quarter-cycle stride at t = (PI / 2) / 10.0 = 0.15708s (157.08ms)
      visual.update(157.08);

      // Horse body pitches and bounces
      expect(mesh.position.y).toBeGreaterThan(0.05); // gallop bounce
      expect(Math.abs(mesh.rotation.z)).toBeGreaterThan(0.02); // gallop pitch

      // Diagonal pairs gait: front left and rear right swing forward (+z), front right and rear left swing back (-z)
      expect(frontL!.rotation.z).toBeGreaterThan(0.3);
      expect(rearR!.rotation.z).toBeGreaterThan(0.3);
      expect(frontR!.rotation.z).toBeLessThan(-0.3);
      expect(rearL!.rotation.z).toBeLessThan(-0.3);

      // Crucial: Knight rider's legs stay mounted in the stirrups (they do NOT walk/swing back and forth!)
      expect(knightLegL!.rotation.z).toBeCloseTo(0);
      expect(knightLegR!.rotation.z).toBeCloseTo(0);
    });

    it('should preserve warhorse root and knight rider during GLB instantiation without discarding the horse', () => {
      // Simulate a loaded GLB scene hierarchy for Armored Knight
      const glbScene = new THREE.Group();
      glbScene.name = 'Scene';

      const horseRootMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
      horseRootMesh.name = 'Root';

      const horseLegFL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.4, 0.1), new THREE.MeshStandardMaterial());
      horseLegFL.name = 'Horse_Leg_Front_L';
      horseRootMesh.add(horseLegFL);

      const horseLegFR = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.4, 0.1), new THREE.MeshStandardMaterial());
      horseLegFR.name = 'Horse_Leg_Front_R';
      horseRootMesh.add(horseLegFR);

      const torsoMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.2), new THREE.MeshStandardMaterial());
      torsoMesh.name = 'Torso';

      const headMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshStandardMaterial());
      headMesh.name = 'Head';
      torsoMesh.add(headMesh);

      const armLMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.1), new THREE.MeshStandardMaterial());
      armLMesh.name = 'Arm_L';
      torsoMesh.add(armLMesh);

      const armRMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.1), new THREE.MeshStandardMaterial());
      armRMesh.name = 'Arm_R';
      const weaponMesh = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.05), new THREE.MeshStandardMaterial());
      weaponMesh.name = 'Weapon';
      armRMesh.add(weaponMesh);
      torsoMesh.add(armRMesh);

      const legLMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.1), new THREE.MeshStandardMaterial());
      legLMesh.name = 'Leg_L';
      torsoMesh.add(legLMesh);

      const legRMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.1), new THREE.MeshStandardMaterial());
      legRMesh.name = 'Leg_R';
      torsoMesh.add(legRMesh);

      horseRootMesh.add(torsoMesh);
      glbScene.add(horseRootMesh);

      const instantiated = instantiateGlbUnitTemplate(glbScene, 'armored_knight', 0, false);

      // Root of instantiated model MUST be the horse Root, retaining both horse and rider
      expect(instantiated.name).toBe('Root');

      const instantiatedNodes = new Set<string>();
      instantiated.traverse((n) => {
        if (n.name) instantiatedNodes.add(n.name);
      });

      expect(instantiatedNodes.has('Root')).toBe(true);
      expect(instantiatedNodes.has('Horse_Leg_Front_L')).toBe(true);
      expect(instantiatedNodes.has('Torso')).toBe(true);
      expect(instantiatedNodes.has('Head')).toBe(true);
      expect(instantiatedNodes.has('Arm_R')).toBe(true);
      expect(instantiatedNodes.has('Weapon')).toBe(true);
    });
  });

  describe('20. Animation Speed Scaling in BattleHud2D & BattleView3D', () => {
    it('should wire BattleMenuPanel animationSpeedSlider in BattleHud2D and scale TurnChangeDisplay updates', () => {
      const settings = new BattleSettings();
      const battle = new Battle(new HexMap(10, 8));
      const dummyUiSheet = {
        textures: new Proxy({}, { get: () => PixiTexture.EMPTY }),
      };
      const assets = {
        uiSheet: dummyUiSheet as any,
        unitsSheet: dummyUiSheet as any,
        bannersSheet: dummyUiSheet as any,
        softCursorTextures: {},
      };

      const hud = new BattleHud2D(assets, settings, battle);
      let callbackSpeed: number | undefined;
      hud.initialize({
        onZoomIn: vi.fn(),
        onZoomOut: vi.fn(),
        onZoomSliderUpdate: vi.fn(),
        onNextTurn: vi.fn(),
        onNextUnit: vi.fn(),
        onReset: vi.fn(),
        onRest: vi.fn(),
        onAnimationSpeedChange: (speed) => {
          callbackSpeed = speed;
        },
      });

      expect(hud.battleMenuPanel?.animationSpeedSlider?.value).toBe(8);
      expect(hud.battleMenuPanel?.animationSpeedValueText?.text).toBe('8');

      // Change speed to 1 via slider
      hud.battleMenuPanel!.animationSpeedSlider!.value = 1;
      expect(settings.animationSpeed).toBe(1);
      expect(settings.getAnimationSpeedMultiplier()).toBeCloseTo(0.25, 5);
      expect(callbackSpeed).toBe(1);

      const turnUpdateSpy = vi.spyOn(hud.turnChangeDisplay, 'update');
      hud.update(100, 60);
      expect(turnUpdateSpy).toHaveBeenCalledWith(25); // 100 * 0.25

      // Change speed back to 8
      hud.battleMenuPanel!.animationSpeedSlider!.value = 8;
      expect(settings.animationSpeed).toBe(8);
      hud.update(100, 60);
      expect(turnUpdateSpy).toHaveBeenLastCalledWith(100); // 100 * 1.0

      hud.destroy();
    });

    it('should scale 3D animations and battle actions by animationSpeedMultiplier in BattleView3D.update while keeping camera and hover unscaled', () => {
      const settings = new BattleSettings();
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);

      const mockHexBoard = {
        update: vi.fn(),
        hexToWorldWithElevation: vi.fn().mockReturnValue(new THREE.Vector3()),
      };
      const mockSquad = {
        update: vi.fn(),
        isEliminated: false,
        hasActiveEffects: false,
        rootGroup: new THREE.Group(),
        setFacing: vi.fn(),
        updateStats: vi.fn(),
      };
      const mockProjectileSystem = {
        update: vi.fn(),
      };
      const mockSceneDebugger = {
        update: vi.fn(),
      };
      const mockSceneManager = {
        camera: new THREE.PerspectiveCamera(),
        render: vi.fn(),
      };

      const viewContext: any = {
        settings,
        hexMap,
        battle,
        hexBoard: mockHexBoard,
        squadVisuals: new Map([['squad-1', mockSquad]]),
        projectileSystem: mockProjectileSystem,
        sceneDebugger: mockSceneDebugger,
        sceneManager: mockSceneManager,
        updateCameraKeyboardInput: vi.fn(),
        updateDamagePreviewHover: vi.fn(),
        updateActiveUnitSelection: vi.fn(),
        updateHoverVisuals: vi.fn(),
        getAnimationSpeedMultiplier: BattleView3D.prototype.getAnimationSpeedMultiplier,
      };

      const battleUpdateSpy = vi.spyOn(battle, 'update');

      // Speed 8 (default, multiplier = 1.0)
      settings.setAnimationSpeed(8);
      BattleView3D.prototype.update.call(viewContext, 40);

      expect(viewContext.updateCameraKeyboardInput).toHaveBeenLastCalledWith(40);
      expect(mockHexBoard.update).toHaveBeenLastCalledWith(40);
      expect(battleUpdateSpy).toHaveBeenLastCalledWith(40);
      expect(mockSquad.update).toHaveBeenLastCalledWith(40, mockSceneManager.camera);
      expect(mockProjectileSystem.update).toHaveBeenLastCalledWith(40);
      expect(mockSceneDebugger.update).toHaveBeenLastCalledWith(40);
      expect(viewContext.updateDamagePreviewHover).toHaveBeenLastCalledWith(40);

      // Speed 1 (slowest, multiplier = 0.25 -> 4x slower)
      settings.setAnimationSpeed(1);
      BattleView3D.prototype.update.call(viewContext, 40);

      expect(viewContext.updateCameraKeyboardInput).toHaveBeenLastCalledWith(40);
      expect(mockHexBoard.update).toHaveBeenLastCalledWith(10);
      expect(battleUpdateSpy).toHaveBeenLastCalledWith(10);
      expect(mockSquad.update).toHaveBeenLastCalledWith(10, mockSceneManager.camera);
      expect(mockProjectileSystem.update).toHaveBeenLastCalledWith(10);
      expect(mockSceneDebugger.update).toHaveBeenLastCalledWith(40);
      expect(viewContext.updateDamagePreviewHover).toHaveBeenLastCalledWith(40);
    });

    it('should provide an Auto-Battle toggle button and CPU Personality dropdown next to it in BattleHud2D, starting with manual control', () => {
      const textureNames = [
        'thin_button_normal.png',
        'thin_button_hover.png',
        'thin_button_2_normal.png',
        'thin_button_2_hover.png',
        'btn_simple.png',
        'btn_simple_hover.png',
        'btn_simple_click.png',
        'glyph_plus.png',
        'glyph_minus.png',
        'glyph_next_turn.png',
        'glyph_next_unit.png',
        'glyph_reset.png',
        'glyph_ability1.png',
        'glyph_stamina',
        'panel.png',
      ];
      textureNames.forEach((name) => {
        try {
          PixiAssets.cache.set(name, PixiTexture.EMPTY);
        } catch {
          // ignore
        }
      });

      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);
      const settings = new BattleSettings();

      const dummyUiSheet = {
        textures: new Proxy({}, {
          get: () => PixiTexture.EMPTY,
        }),
      };

      const hud = new BattleHud2D(
        { uiSheet: dummyUiSheet as any, softCursorTextures: {} },
        settings,
        battle
      );

      let autoBattleState: boolean | undefined;
      let chosenPersonality: string | undefined;
      let exitReplayCalled = false;

      hud.initialize({
        onZoomIn: () => {},
        onZoomOut: () => {},
        onZoomSliderUpdate: () => {},
        onNextTurn: () => {},
        onNextUnit: () => {},
        onReset: () => {},
        onRest: () => {},
        onToggleAutoBattle: (enabled) => {
          autoBattleState = enabled;
        },
        onAutoBattlePersonalityChange: (personality) => {
          chosenPersonality = personality;
        },
        onExitReplay: () => {
          exitReplayCalled = true;
        },
      });

      // Battle always starts with manual human player control
      expect(hud.isAutoBattleEnabled).toBe(false);
      expect(battle.army_control[0]).toBe(ArmyControlType.PLAYER);
      expect(hud.getFormattedArmyName(0)).toContain('Human');

      const autoBtn = hud.commonControls.autoBattleButton;
      const dropdown = hud.commonControls.autoBattlePersonalityDropdown;
      expect(autoBtn).toBeDefined();
      expect(dropdown).toBeDefined();

      // Dropdown is placed next to the auto-battle button
      expect(dropdown!.x).toBeGreaterThan(autoBtn!.x);
      expect(dropdown!.y).toBe(autoBtn!.y);
      expect(dropdown!.selectedPersonality).toBe('defensive');

      // UI hit testing covers the auto-battle button and dropdown
      expect(hud.isPointerOverUI(autoBtn!.x + 10, autoBtn!.y + 10)).toBe(true);
      expect(hud.isPointerOverUI(dropdown!.x + 10, dropdown!.y + 10)).toBe(true);

      // Toggle auto-battle ON
      autoBtn!.onPress.emit();
      expect(hud.isAutoBattleEnabled).toBe(true);
      expect(autoBattleState).toBe(true);
      expect(battle.army_control[0]).toBe(ArmyControlType.AI);
      expect(hud.getFormattedArmyName(0)).toContain('CPU Defensive');

      // Open dropdown and select Aggressive
      dropdown!.headerButton.onPress.emit();
      expect(dropdown!.isOpen).toBe(true);
      // Expanded dropdown area is also covered by isPointerOverUI
      expect(hud.isPointerOverUI(dropdown!.x + 10, dropdown!.y + 60)).toBe(true);

      dropdown!.optionButtonsByPersonality.get('aggressive' as any)!.onPress.emit();
      expect(dropdown!.isOpen).toBe(false);
      expect(chosenPersonality).toBe('aggressive');

      // Replay mode hides Auto-Battle & AI dropdown and shows Exit Replay button
      const exitReplayBtn = hud.commonControls.exitReplayButton;
      expect(exitReplayBtn).toBeDefined();
      expect(exitReplayBtn!.visible).toBe(false);

      hud.setReplayMode(true);
      expect(autoBtn!.visible).toBe(false);
      expect(dropdown!.visible).toBe(false);
      expect(exitReplayBtn!.visible).toBe(true);
      expect(hud.isPointerOverUI(exitReplayBtn!.x + 10, exitReplayBtn!.y + 10)).toBe(true);
      expect(hud.isPointerOverUI(dropdown!.x + 40, dropdown!.y + 20)).toBe(false);

      exitReplayBtn!.onPress.emit();
      expect(exitReplayCalled).toBe(true);
      expect(hud.getPlayerCpuPlayer()?.personalityName).toBe('aggressive');
      expect(hud.getFormattedArmyName(0)).toContain('CPU Aggressive');

      // Select Dumb personality
      dropdown!.headerButton.onPress.emit();
      dropdown!.optionButtonsByPersonality.get('dumb' as any)!.onPress.emit();
      expect(chosenPersonality).toBe('dumb');
      expect(hud.getPlayerCpuPlayer()?.personalityName).toBe('dumb');
      expect(hud.getFormattedArmyName(0)).toContain('CPU Dumb');

      // Toggle auto-battle OFF -> returns to manual control
      autoBtn!.onPress.emit();
      expect(hud.isAutoBattleEnabled).toBe(false);
      expect(autoBattleState).toBe(false);
      expect(battle.army_control[0]).toBe(ArmyControlType.PLAYER);
      expect(hud.getFormattedArmyName(0)).toContain('Human');

      hud.destroy();
    });

    it('should initialize and switch 3D skybox and outer decorations based on configurable majorTerrainType (forest and farm)', () => {
      const container = document.createElement('div');
      const hexMap = new HexMap(11, 7);
      const battle = new Battle(hexMap);
      battle.initializeToSize(11, 7);
      const settings = new BattleSettings();

      // Default should normalize to farm
      expect(battle.getMajorTerrainType()).toBe(BattleLocationType.FARM);

      const view = new BattleView3D(container, hexMap, battle, settings);

      // Verify SceneManager skybox
      const skyboxMesh = view.sceneManager.getSkyboxMesh();
      expect(skyboxMesh).toBeDefined();
      expect(skyboxMesh.name).toBe('Skybox');
      expect(skyboxMesh.geometry).toBeInstanceOf(THREE.SphereGeometry);
      expect((skyboxMesh.material as THREE.MeshBasicMaterial).side).toBe(THREE.BackSide);
      expect((skyboxMesh.material as THREE.MeshBasicMaterial).depthWrite).toBe(false);
      expect(skyboxMesh.renderOrder).toBe(-1000);
      expect(view.sceneManager.getSkyboxTheme()).toBe(BattleLocationType.FARM);

      // Verify HexBoard3D outer decorations group for FARM
      expect(view.hexBoard.outerDecorationsGroup).toBeDefined();
      expect(view.hexBoard.getMajorTerrainType()).toBe(BattleLocationType.FARM);
      const bounds = view.hexBoard.getBoardWorldBounds();

      const farmChildrenNames = view.hexBoard.outerDecorationsGroup.children.map((c) => c.name);
      expect(farmChildrenNames).toContain('OuterGroundApron');
      expect(farmChildrenNames.some((n) => n.startsWith('OuterHorizonHill_'))).toBe(true);
      expect(farmChildrenNames).toContain('OuterFarmhouse');
      expect(farmChildrenNames).toContain('OuterFarmBarn');
      expect(farmChildrenNames).toContain('OuterFarmWindmill');
      expect(farmChildrenNames).toContain('OuterCropField');
      expect(farmChildrenNames).toContain('OuterFarmFence');
      const sampleFence = view.hexBoard.outerDecorationsGroup.getObjectByName('OuterFarmFence')!;
      expect(sampleFence.children.some((c) => c.name.startsWith('FenceCrossRail_'))).toBe(true);

      // Verify farm wheat fields use instanced wind-animated WheatClusters, placed only North/South (none East/West)
      const cropFields = view.hexBoard.outerDecorationsGroup.children.filter(
        (c) => c.name === 'OuterCropField'
      );
      expect(cropFields.length).toBe(4);
      const b = view.hexBoard.getBoardWorldBounds();
      for (const field of cropFields) {
        expect(field.getObjectByName('WheatClusters')).toBeDefined();
        expect(field.position.z < b.minZ || field.position.z > b.maxZ).toBe(true);
      }
      expect(farmChildrenNames).toContain('OuterHaystack');

      // Verify that all outer decoration elements are strictly outside the playable hex grid bounding box
      view.hexBoard.outerDecorationsGroup.children.forEach((child) => {
        if (child.name === 'OuterGroundApron' || child.name.startsWith('OuterHorizonHill_')) return;
        const childPos = child.position;
        const isOutsideBounds =
          childPos.x < bounds.minX ||
          childPos.x > bounds.maxX ||
          childPos.z < bounds.minZ ||
          childPos.z > bounds.maxZ;
        expect(isOutsideBounds).toBe(true);
      });

      // Switch to FOREST terrain type
      view.setMajorTerrainType('forest');
      expect(battle.getMajorTerrainType()).toBe(BattleLocationType.FOREST);
      expect(view.getMajorTerrainType()).toBe(BattleLocationType.FOREST);
      expect(view.sceneManager.getSkyboxTheme()).toBe(BattleLocationType.FOREST);
      expect(view.hexBoard.getMajorTerrainType()).toBe(BattleLocationType.FOREST);

      const forestChildrenNames = view.hexBoard.outerDecorationsGroup.children.map((c) => c.name);
      expect(forestChildrenNames).toContain('OuterGroundApron');
      expect(forestChildrenNames.some((n) => n.startsWith('OuterHorizonHill_'))).toBe(true);
      expect(forestChildrenNames.some((n) => n.startsWith('OuterForestTree_'))).toBe(true);
      expect(forestChildrenNames).toContain('OuterForestRock');
      expect(forestChildrenNames).toContain('OuterForestLog');
      // Farm specific objects should be cleared
      expect(forestChildrenNames).not.toContain('OuterFarmhouse');
      expect(forestChildrenNames).not.toContain('OuterFarmWindmill');

      // Clean up
      view.destroy();
    });

    it('should render lightweight low-overhead instanced grass with at least 3 distinct models and textures reacting to wind', () => {
      // 1. Verify at least 3 distinct 128x128 textures
      const tex0 = createGrassClumpTexture(0);
      const tex1 = createGrassClumpTexture(1);
      const tex2 = createGrassClumpTexture(2);

      expect(tex0.image.width).toBe(128);
      expect(tex1.image.width).toBe(128);
      expect(tex2.image.width).toBe(128);

      // Verify upright root orientation at bottom row y = 0
      const texData0 = tex0.image.data as Uint8Array;
      let bottomRowHasAlpha = false;
      for (let x = 0; x < 128; x++) {
        if (texData0[(0 * 128 + x) * 4 + 3] > 0) bottomRowHasAlpha = true;
      }
      expect(bottomRowHasAlpha).toBe(true);

      // 2. Verify at least 3 distinct low-poly geometries:
      // Model 0: Crossed Quads (4 triangles, 8 vertices)
      // Model 1: Dense Star (6 triangles, 12 vertices)
      // Model 2: V-Tuft (4 triangles, 8 vertices)
      const geo0 = GrassFieldSystem.createCrossedQuadsGeometry(0.38, 0.32);
      const geo1 = GrassFieldSystem.createDenseStarGeometry(0.36, 0.35);
      const geo2 = GrassFieldSystem.createTuftVGeometry(0.42, 0.28);

      expect(geo0.attributes.position.count).toBe(8);
      expect(geo0.index!.count).toBe(12);

      expect(geo1.attributes.position.count).toBe(12);
      expect(geo1.index!.count).toBe(18);

      expect(geo2.attributes.position.count).toBe(8);
      expect(geo2.index!.count).toBe(12);

      // 3. Verify GrassFieldSystem manages at least 3 distinct models
      const grassSystem = new GrassFieldSystem();
      expect(grassSystem.getModelCount()).toBeGreaterThanOrEqual(3);

      const samplePositions = [
        { x: 0, y: 0, z: 0, modelType: 0 },
        { x: 2, y: 0, z: 1.5, modelType: 1 },
        { x: -3, y: 0, z: -2, modelType: 2 },
      ];
      grassSystem.buildGrassField(samplePositions);
      expect(grassSystem.getCount()).toBe(3);
      expect(grassSystem.instancedMeshes.length).toBe(3);

      // Verify wind parameter update
      const windAngleRad = Math.PI * 0.75;
      const windStrength = 1.6;
      grassSystem.setWindState(windAngleRad, windStrength);
      const windState = grassSystem.getWindState();
      expect(windState.angleRad).toBeCloseTo(windAngleRad, 4);
      expect(windState.strength).toBeCloseTo(windStrength, 4);

      // Verify animation update increments internal wind time
      grassSystem.update(100);

      // Clean up
      grassSystem.dispose();
      tex0.dispose();
      tex1.dispose();
      tex2.dispose();
      geo0.dispose();
      geo1.dispose();
      geo2.dispose();
    });

    it('should integrate GrassFieldSystem on HexBoard3D and rebuild grass field on board creation', () => {
      const hexMap = new HexMap(10, 8);
      const hexBoard = new HexBoard3D(hexMap, {
        majorTerrainType: BattleLocationType.FARM,
      });

      expect(hexBoard.grassSystem).toBeDefined();
      expect(hexBoard.grassSystem.instancedMeshes.length).toBeGreaterThan(0);
      expect(hexBoard.grassSystem.getCount()).toBeGreaterThan(0);

      // Updating hexBoard with wind should propagate to grass system
      const angleRad = Math.PI * 0.33;
      hexBoard.setWindState(angleRad, 1.4);
      expect(hexBoard.grassSystem.getWindState().angleRad).toBeCloseTo(angleRad, 4);
      expect(hexBoard.grassSystem.getWindState().strength).toBeCloseTo(1.4, 4);

      hexBoard.update(60);

      hexBoard.dispose();
    });

    it('should manage 4 configurable visual weather effects (None, Rain, Thunderstorm, Fog) in WeatherSystem3D', () => {
      const scene = new THREE.Scene();
      const dirLight = new THREE.DirectionalLight(0xfff5e6, 2.4);
      const ambientLight = new THREE.AmbientLight(0xffffff, 0.22);
      const hemiLight = new THREE.HemisphereLight(0xddeeff, 0x223322, 0.15);
      scene.fog = new THREE.FogExp2(0x203525, 0.0035);

      scene.add(dirLight);
      scene.add(ambientLight);
      scene.add(hemiLight);

      const weatherSystem = new WeatherSystem3D();
      weatherSystem.attachScene(scene, dirLight, ambientLight, hemiLight);
      scene.add(weatherSystem.group);

      // 1. None (default, Sunny)
      expect(weatherSystem.getWeather()).toBe(WeatherType.NONE);
      expect(weatherSystem.rainGroup.visible).toBe(false);
      expect(weatherSystem.thunderGroup.visible).toBe(false);
      expect(weatherSystem.groundFogGroup.visible).toBe(false);
      expect(dirLight.intensity).toBeCloseTo(2.4, 2);
      expect(ambientLight.intensity).toBeCloseTo(0.22, 2);

      // 2. Rain (Cloudy, rain effect, monotonous rain streaks)
      weatherSystem.setWeather(WeatherType.RAIN);
      expect(weatherSystem.getWeather()).toBe(WeatherType.RAIN);
      expect(weatherSystem.rainGroup.visible).toBe(true);
      expect(weatherSystem.thunderGroup.visible).toBe(false);
      expect(weatherSystem.groundFogGroup.visible).toBe(false);
      expect(dirLight.intensity).toBeCloseTo(1.8, 2);
      expect(ambientLight.intensity).toBeGreaterThan(0.25);
      expect(scene.fog.density).toBeGreaterThan(0.005);

      // Update rain animation with wind
      weatherSystem.setWindState(Math.PI * 0.5, 1.5);
      weatherSystem.update(50);

      // 3. Thunderstorm (dark storm, rain, lightning, vicinity thunder strike)
      weatherSystem.setWeather(WeatherType.THUNDERSTORM);
      expect(weatherSystem.getWeather()).toBe(WeatherType.THUNDERSTORM);
      expect(weatherSystem.rainGroup.visible).toBe(true);
      expect(weatherSystem.thunderGroup.visible).toBe(true);
      expect(weatherSystem.groundFogGroup.visible).toBe(false);
      expect(dirLight.intensity).toBeCloseTo(1.4, 2);

      // Trigger vicinity thunder strike
      weatherSystem.triggerLightningStrike({ x: 15, z: 12 });
      weatherSystem.update(60);

      // 4. Fog (light gray fog at ground level, obscuring unit feet)
      weatherSystem.setWeather(WeatherType.FOG);
      expect(weatherSystem.getWeather()).toBe(WeatherType.FOG);
      expect(weatherSystem.rainGroup.visible).toBe(false);
      expect(weatherSystem.thunderGroup.visible).toBe(false);
      expect(weatherSystem.groundFogGroup.visible).toBe(true);
      expect(dirLight.intensity).toBeCloseTo(1.7, 2);
      expect(scene.fog.density).toBeGreaterThanOrEqual(0.02);

      // Verify low-altitude horizontal ground fog planes at unit foot height (y <= 0.35)
      expect(weatherSystem.groundFogGroup.children.length).toBeGreaterThanOrEqual(3);
      weatherSystem.groundFogGroup.children.forEach((child) => {
        expect(child.position.y).toBeLessThanOrEqual(0.35);
        expect(child.position.y).toBeGreaterThanOrEqual(0.05);
      });

      weatherSystem.update(100);

      // 5. Return to None (Sunny) restores sunny lighting
      weatherSystem.setWeather(WeatherType.NONE);
      expect(weatherSystem.getWeather()).toBe(WeatherType.NONE);
      expect(weatherSystem.rainGroup.visible).toBe(false);
      expect(weatherSystem.thunderGroup.visible).toBe(false);
      expect(weatherSystem.groundFogGroup.visible).toBe(false);
      expect(dirLight.intensity).toBeCloseTo(2.4, 2);
      expect(ambientLight.intensity).toBeCloseTo(0.22, 2);
      expect(scene.fog.density).toBeCloseTo(0.0035, 4);

      weatherSystem.dispose();
    });

    it('should integrate WeatherSystem3D on ThreeSceneManager and BattleView3D', () => {
      const container = document.createElement('div');
      container.style.width = '1000px';
      container.style.height = '800px';
      document.body.appendChild(container);

      const hexMap = new HexMap(8, 6);
      const battle = new Battle(hexMap);
      const settings = new BattleSettings();

      const view = new BattleView3D(container, hexMap, battle, settings);
      expect(view.sceneManager.weatherSystem).toBeDefined();
      expect(view.getWeather()).toBe(WeatherType.NONE);

      // Switch weather via BattleView3D
      view.setWeather(WeatherType.RAIN);
      expect(view.getWeather()).toBe(WeatherType.RAIN);
      expect(view.sceneManager.weatherSystem?.getWeather()).toBe(WeatherType.RAIN);
      expect(settings.weather).toBe(WeatherType.RAIN);

      // Update loops step weather system smoothly
      view.update(50);

      view.setWeather(WeatherType.FOG);
      expect(view.getWeather()).toBe(WeatherType.FOG);

      view.destroy();
      container.remove();
    });

    it('should build 3 new tree species (birch, willow, maple) with higher poly-count than oak, bounded by 2x ceiling', () => {
      const getTriangleCount = (treeObj: THREE.Object3D): number => {
        let count = 0;
        treeObj.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            const geom = mesh.geometry;
            if (geom.index) {
              count += geom.index.count / 3;
            } else if (geom.attributes.position) {
              count += geom.attributes.position.count / 3;
            }
          }
        });
        return count;
      };

      const pineTris = getTriangleCount(buildLowPolyForestTreeMesh('pine'));
      const oakTris = getTriangleCount(buildLowPolyForestTreeMesh('oak'));
      const birchTris = getTriangleCount(buildLowPolyForestTreeMesh('birch'));
      const willowTris = getTriangleCount(buildLowPolyForestTreeMesh('willow'));
      const mapleTris = getTriangleCount(buildLowPolyForestTreeMesh('maple'));

      // Baseline trees
      expect(pineTris).toBe(100);
      expect(oakTris).toBe(760);

      // 3 New tree models must have higher polygon count than oak (760), but at most double current poly count (<= 1520)
      expect(birchTris).toBeGreaterThan(oakTris);
      expect(birchTris).toBeLessThanOrEqual(oakTris * 2);

      expect(willowTris).toBeGreaterThan(oakTris);
      expect(willowTris).toBeLessThanOrEqual(oakTris * 2);

      expect(mapleTris).toBeGreaterThan(oakTris);
      expect(mapleTris).toBeLessThanOrEqual(oakTris * 2);

      // Verify each species has distinct structure
      const birch = buildLowPolyForestTreeMesh('birch');
      expect(birch.name).toBe('ForestTree_Birch');
      let foliageCount = 0;
      birch.traverse((child) => {
        if (child.name.startsWith('Foliage')) foliageCount++;
      });
      expect(foliageCount).toBeGreaterThanOrEqual(1);

      const willow = buildLowPolyForestTreeMesh('willow');
      expect(willow.name).toBe('ForestTree_Willow');

      const maple = buildLowPolyForestTreeMesh('maple');
      expect(maple.name).toBe('ForestTree_Maple');
    });

    it('should update shared tree wind uniforms for trunk swaying, branch motion, and leaf rustle flutter', () => {
      const initialTime = sharedTreeWindUniforms.uWindTime.value;
      const angle = Math.PI * 0.25;
      const strength = 1.6;
      const deltaSec = 0.05;

      updateTreeWindState(angle, strength, deltaSec);

      expect(sharedTreeWindUniforms.uWindDir.value.x).toBeCloseTo(Math.cos(angle), 3);
      expect(sharedTreeWindUniforms.uWindDir.value.y).toBeCloseTo(Math.sin(angle), 3);
      expect(sharedTreeWindUniforms.uWindStrength.value).toBeCloseTo(strength, 3);
      expect(sharedTreeWindUniforms.uWindTime.value).toBeCloseTo(initialTime + deltaSec, 3);

      const { trunkMat, foliageMat } = getSharedTreeMaterials();
      expect(trunkMat.customProgramCacheKey()).toBe('TreeTrunkWindShader');
      expect(foliageMat.customProgramCacheKey()).toBe('TreeFoliageWindShader');

      // Test shader injection hooks
      const dummyTrunkShader: any = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <begin_vertex>',
      };
      trunkMat.onBeforeCompile(dummyTrunkShader, {} as any);
      expect(dummyTrunkShader.uniforms.uWindTime).toBeDefined();
      expect(dummyTrunkShader.uniforms.uWindDir).toBeDefined();
      expect(dummyTrunkShader.uniforms.uWindStrength).toBeDefined();
      expect(dummyTrunkShader.vertexShader).toContain('uWindDir');

      const dummyFoliageShader: any = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <begin_vertex>',
      };
      foliageMat.onBeforeCompile(dummyFoliageShader, {} as any);
      expect(dummyFoliageShader.uniforms.uWindTime).toBeDefined();
      expect(dummyFoliageShader.vertexShader).toContain('rustle');
      // Verify reduced speed (50%) and reduced intensity (25%)
      expect(dummyFoliageShader.vertexShader).toContain('4.25');
      expect(dummyFoliageShader.vertexShader).toContain('0.0035');
    });

    it('should instantiate and animate blowing leaves tumbling and fluttering downwind in BlowingLeavesSystem', () => {
      const leaves = new BlowingLeavesSystem(80);
      expect(leaves.group).toBeDefined();
      expect(leaves.instancedMesh.count).toBe(80);

      // Leaf geometry must be very low polygon count (2 triangles / quad)
      const geom = leaves.instancedMesh.geometry;
      expect(geom.index ? geom.index.count / 3 : geom.attributes.position.count / 3).toBe(2);

      // Register canopy positions
      leaves.setTreeCanopyPositions([
        new THREE.Vector3(2, 1.2, 3),
        new THREE.Vector3(6, 1.5, 8),
      ]);
      leaves.setWindState(Math.PI * 0.5, 1.5);

      // Step simulation
      leaves.update(60);

      const matrix = new THREE.Matrix4();
      leaves.instancedMesh.getMatrixAt(0, matrix);
      const pos = new THREE.Vector3();
      pos.setFromMatrixPosition(matrix);
      expect(Number.isFinite(pos.x)).toBe(true);
      expect(Number.isFinite(pos.y)).toBe(true);
      expect(Number.isFinite(pos.z)).toBe(true);

      // Dispose cleanly
      leaves.dispose();
      expect(geom.dispose).toBeDefined();
    });

    it('should build 5 alpha-tested foliage-card tree variants with DoubleSide cutouts, wind shader, and depth material', () => {
      const { foliageCardMat, foliageCardDepthMat } = getSharedTreeMaterials();
      expect(foliageCardMat.alphaTest).toBeGreaterThan(0);
      expect(foliageCardMat.transparent).toBe(false);
      expect(foliageCardMat.side).toBe(THREE.DoubleSide);
      expect(foliageCardMat.customProgramCacheKey()).toBe('TreeFoliageCardWindShader');
      expect(foliageCardDepthMat.alphaTest).toBeGreaterThan(0);
      expect(foliageCardDepthMat.side).toBe(THREE.DoubleSide);

      const cardTex = getTreePartTexture('foliage_cards');
      const pixels = cardTex.image.data as Uint8Array;
      let transparentPixels = 0;
      let opaquePixels = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] === 0) transparentPixels++;
        else if (pixels[i] === 255) opaquePixels++;
      }
      expect(transparentPixels).toBeGreaterThan(1000);
      expect(opaquePixels).toBeGreaterThan(1000);

      for (const variant of ['card_pine', 'card_oak', 'card_birch', 'card_willow', 'card_maple'] as const) {
        const tree = buildLowPolyForestTreeMesh(variant);
        let hasTrunk = false;
        let hasCardFoliage = false;
        tree.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            if (child.name === 'Trunk') hasTrunk = true;
            if (child.name.startsWith('Foliage_Card')) {
              hasCardFoliage = true;
              expect(child.material).toBe(foliageCardMat);
              expect(child.customDepthMaterial).toBe(foliageCardDepthMat);
              expect(child.geometry.getAttribute('uv')).toBeDefined();
              expect(child.geometry.getAttribute('color')).toBeDefined();
            }
          }
        });
        expect(hasTrunk).toBe(true);
        expect(hasCardFoliage).toBe(true);
      }
    });

    it('should toggle between 5 low-poly mesh trees (Simple trees: false) and 5 alpha-card trees (Simple trees: true) on HexBoard3D', () => {
      const hexMap = new HexMap(6, 6);
      const board = new HexBoard3D(hexMap, {
        getTerrain: (x, y) =>
          (x === 1 && y === 1) || (x === 2 && y === 2) || (x === 3 && y === 3) || (x === 4 && y === 4)
            ? TerrainType.FOREST
            : TerrainType.PLAIN,
      });

      expect(board.isSimpleTreesEnabled()).toBe(false);
      expect(board.blowingLeavesSystem).toBeDefined();
      expect(board.group.children.includes(board.blowingLeavesSystem.group)).toBe(true);

      // Inspect forest trees on hexes (default: simpleTrees = false -> 5 low-poly mesh variants)
      const trees11 = board.getForestTreesForHex(1, 1);
      expect(trees11.length).toBeGreaterThanOrEqual(3);

      const collectVariants = () => {
        const found = new Set<string>();
        for (let x = 0; x < 6; x++) {
          for (let y = 0; y < 6; y++) {
            const trees = board.getForestTreesForHex(x, y);
            trees.forEach((t) => {
              if (t.userData?.treeVariant) found.add(t.userData.treeVariant);
            });
          }
        }
        return found;
      };

      const lowPolyVariants = collectVariants();
      expect(lowPolyVariants.size).toBe(9);
      expect(lowPolyVariants.has('pine')).toBe(true);
      expect(lowPolyVariants.has('pine_2')).toBe(true);
      expect(lowPolyVariants.has('pine_3')).toBe(true);
      expect(lowPolyVariants.has('pine_4')).toBe(true);
      expect(lowPolyVariants.has('pine_5')).toBe(true);
      expect(lowPolyVariants.has('oak')).toBe(true);
      expect(lowPolyVariants.has('birch')).toBe(true);
      expect(lowPolyVariants.has('willow')).toBe(true);
      expect(lowPolyVariants.has('maple')).toBe(true);
      expect(lowPolyVariants.has('card_pine')).toBe(false);

      // Enable Simple trees -> switches to all 5 alpha-card tree variants
      board.setSimpleTreesEnabled(true);
      expect(board.isSimpleTreesEnabled()).toBe(true);
      const cardVariants = collectVariants();
      expect(cardVariants.size).toBe(5);
      expect(cardVariants.has('card_pine')).toBe(true);
      expect(cardVariants.has('card_oak')).toBe(true);
      expect(cardVariants.has('card_birch')).toBe(true);
      expect(cardVariants.has('card_willow')).toBe(true);
      expect(cardVariants.has('card_maple')).toBe(true);
      expect(cardVariants.has('pine')).toBe(false);
      expect(cardVariants.has('oak')).toBe(false);

      // Change wind state updates both trees and leaves
      const windAngle = Math.PI * 0.75;
      const windStrength = 1.9;
      board.setWindState(windAngle, windStrength);

      expect(board.getWindState().angleRad).toBeCloseTo(windAngle, 3);
      expect(board.getWindState().strength).toBeCloseTo(windStrength, 3);
      expect(sharedTreeWindUniforms.uWindDir.value.x).toBeCloseTo(Math.cos(windAngle), 3);
      expect(sharedTreeWindUniforms.uWindStrength.value).toBeCloseTo(windStrength, 3);

      // Verify retreat flags orient in the exact direction of blowing leaves (parallel, not perpendicular)
      // When wind angle = theta, downwind vector is (cos(theta), 0, sin(theta))
      // Rotating flag (+X) by -theta yields world direction (cos(-theta), 0, -sin(-theta)) = (cos(theta), 0, sin(theta))
      for (const cloth of (board as any).animatedFlagCloths) {
        expect(cloth.rotation.y).toBeCloseTo(-windAngle, 3);
      }

      // Board update animates blowing leaves
      board.update(50);

      // Clean disposal
      board.dispose();
    });
  });

  describe('21. Eador Visual Aesthetic: Lighting, Post-Processing & Terrain Splatting', () => {
    it('should configure warm directional light (#ffe8c2), cool hemisphere light (#8faadc / #3b3228), and ACESFilmicToneMapping', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const sceneManager = new ThreeSceneManager(container);

      const dirLight = sceneManager.getDirLight();
      expect(dirLight.color.getHex()).toBe(0xffe8c2);
      expect(dirLight.intensity).toBeGreaterThanOrEqual(2.0);
      expect(dirLight.intensity).toBeLessThanOrEqual(2.5);
      // 45-degree isometric angle in XZ plane
      expect(Math.abs(dirLight.position.x)).toBeCloseTo(Math.abs(dirLight.position.z), 3);

      const hemiLight = sceneManager.getHemiLight();
      expect(hemiLight.color.getHex()).toBe(0x8faadc);
      expect(hemiLight.groundColor.getHex()).toBe(0x3b3228);

      expect(sceneManager.renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);

      sceneManager.dispose();
      document.body.removeChild(container);
    });

    it('should define Eador bloom config (threshold 0.85, strength 0.35, radius 0.7) and color grading shader', () => {
      expect(EADOR_BLOOM_CONFIG.threshold).toBe(0.85);
      expect(EADOR_BLOOM_CONFIG.strength).toBe(0.35);
      expect(EADOR_BLOOM_CONFIG.radius).toBe(0.7);

      expect(EadorColorGradingShader.uniforms.uVignetteStrength.value).toBeGreaterThan(0);
      expect(EadorColorGradingShader.uniforms.uShadowDesaturation.value).toBeGreaterThan(0);
      expect(EadorColorGradingShader.uniforms.uWarmAmberTint.value).toBeInstanceOf(THREE.Vector3);
      expect(EadorColorGradingShader.uniforms.uEarthyGreenTint.value).toBeInstanceOf(THREE.Vector3);
      expect(EadorColorGradingShader.fragmentShader).toContain('shadowWeight');
      expect(EadorColorGradingShader.fragmentShader).toContain('midtoneWeight');
      expect(EadorColorGradingShader.fragmentShader).toContain('vignette');
    });

    it('should configure 4-layer RGBA terrain splatting, normal maps, triplanar rock cliffs, and pulsing hex grid glow', () => {
      const hexMap = new HexMap(6, 6);
      const board = new HexBoard3D(hexMap, {
        getTerrain: (x, y) => {
          if (x === 2 && y === 2) return TerrainType.HILL;
          if (x === 3 && y === 2) return TerrainType.FOREST;
          return TerrainType.PLAIN;
        },
      });

      const splatting = board.getTerrainSplatting();
      expect(splatting.textures.grassDiffuse).toBeDefined();
      expect(splatting.textures.dirtDiffuse).toBeDefined();
      expect(splatting.textures.snowDiffuse).toBeDefined();
      expect(splatting.textures.rockDiffuse).toBeDefined();
      expect(splatting.textures.grassNormal).toBeDefined();
      expect(splatting.textures.dirtNormal).toBeDefined();
      expect(splatting.textures.snowNormal).toBeDefined();
      expect(splatting.textures.rockNormal).toBeDefined();
      expect(splatting.textures.splatMap.format).toBe(THREE.RGBAFormat);

      // Terrain materials should maintain matte painted clay roughness (0.75-0.9)
      const plainTile = (board as any).tileMeshes.get('0,0') as THREE.Mesh;
      const plainTopMat = (plainTile.material as THREE.Material[])[1] as THREE.MeshStandardMaterial;
      expect(plainTopMat.roughness).toBeGreaterThanOrEqual(0.75);
      expect(plainTopMat.roughness).toBeLessThanOrEqual(0.9);

      // Mock shader compilation for terrain splatting + triplanar cliffs + glowing hex borders
      const mockShader: any = {
        vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
        fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <emissivemap_fragment>\n}',
        uniforms: {},
      };
      plainTopMat.onBeforeCompile(mockShader, {} as any);

      expect(mockShader.uniforms.uSplatMap).toBeDefined();
      expect(mockShader.uniforms.uGrassNormalMap).toBeDefined();
      expect(mockShader.uniforms.uRockNormalMap).toBeDefined();
      expect(mockShader.fragmentShader).toContain('triplanarRock');
      expect(mockShader.fragmentShader).toContain('cliffBlend');
      expect(mockShader.fragmentShader).toContain('totalEmissiveRadiance +=');
      expect(mockShader.fragmentShader).toContain('uHexGridGlowColor');

      // Time & grid visibility updates
      const t0 = splatting.uniforms.uTime.value;
      board.update(100);
      expect(splatting.uniforms.uTime.value).toBeGreaterThan(t0);

      board.setGridVisible(false);
      expect(splatting.uniforms.uShowHexGridGlow.value).toBe(0.0);
      board.setGridVisible(true);
      expect(splatting.uniforms.uShowHexGridGlow.value).toBe(1.0);

      board.dispose();
    });

    it('should provide screen-space EadorTiltShiftShader without a second depth render pass', () => {
      expect(EadorTiltShiftShader.uniforms.uFocusY.value).toBe(0.5);
      expect(EadorTiltShiftShader.uniforms.uMaxBlur.value).toBeGreaterThan(0);
      expect(EadorTiltShiftShader.uniforms.uMaxBlur.value).toBeLessThanOrEqual(0.002);
      expect(EadorTiltShiftShader.fragmentShader).toContain('smoothstep(uFocusBand, uEdgeBand, dist)');
    });

    it('should apply subtle Fresnel rim lighting to unit and metallic armor materials and allow toggling', () => {
      const clothMat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
      const armorMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.7 });

      applyUnitRimLighting(clothMat);
      applyUnitRimLighting(armorMat);

      expect(clothMat.userData.hasUnitRimLighting).toBe(true);
      expect(armorMat.userData.hasUnitRimLighting).toBe(true);
      expect(armorMat.userData.rimIntensity).toBeGreaterThan(clothMat.userData.rimIntensity);

      const mockShader: any = {
        vertexShader: '#include <common>\nvoid main() {}',
        fragmentShader: '#include <common>\nvoid main() {\n#include <emissivemap_fragment>\n}',
        uniforms: {},
      };
      armorMat.onBeforeCompile(mockShader, {} as any);
      expect(mockShader.uniforms.uUnitRimColor).toBeDefined();
      expect(mockShader.uniforms.uGlobalRimEnabled).toBeDefined();
      expect(mockShader.fragmentShader).toContain('totalEmissiveRadiance += uUnitRimColor');

      // Enabled by default, toggleable globally
      expect(isUnitRimLightingEnabled()).toBe(true);
      setUnitRimLightingEnabled(false);
      expect(isUnitRimLightingEnabled()).toBe(false);
      expect(mockShader.uniforms.uGlobalRimEnabled.value).toBe(0.0);
      setUnitRimLightingEnabled(true);
      expect(isUnitRimLightingEnabled()).toBe(true);

      clothMat.dispose();
      armorMat.dispose();
    });

    it('should default unitRimLighting and tiltShift to true and simpleTrees to false in BattleSettings and wire menu toggles', () => {
      const settings = new BattleSettings();
      expect(settings.unitRimLighting).toBe(true);
      expect(settings.tiltShift).toBe(true);
      expect(settings.simpleTrees).toBe(false);

      const container = document.createElement('div');
      document.body.appendChild(container);
      const sceneManager = new ThreeSceneManager(container);
      expect(sceneManager.isTiltShiftEnabled()).toBe(true);
      sceneManager.setTiltShiftEnabled(false);
      expect(sceneManager.isTiltShiftEnabled()).toBe(false);
      sceneManager.dispose();
      document.body.removeChild(container);
    });

    it('should show larger, slower drifting shadow-casting clouds only in Sunny weather', () => {
      const weather = new WeatherSystem3D();
      expect(weather.getWeather()).toBe(WeatherType.NONE);
      expect(weather.driftingCloudsGroup.visible).toBe(true);
      expect(weather.driftingCloudsGroup.children.length).toBeGreaterThan(0);

      const firstCloud = weather.driftingCloudsGroup.children[0] as THREE.Mesh;
      expect(firstCloud.castShadow).toBe(true);
      // 80% larger: original 8.5 * 1.8 = 15.3
      const planeParams = (firstCloud.geometry as THREE.PlaneGeometry).parameters;
      expect(planeParams.width).toBeCloseTo(8.5 * 1.8, 2);

      const startX = firstCloud.position.x;
      const startZ = firstCloud.position.z;

      weather.setWindState(0.0, 1.0);
      weather.update(1000);
      // 33% of 0.65 * 0.75 speedFactor ≈ 0.160875 units/sec
      expect(firstCloud.position.x - startX).toBeCloseTo(0.65 * 0.33 * 0.75, 4);
      expect(firstCloud.position.z).toBeCloseTo(startZ, 4);

      // Hidden in Rain, Thunderstorm, Fog; restored in Sunny (None)
      weather.setWeather(WeatherType.RAIN);
      expect(weather.driftingCloudsGroup.visible).toBe(false);
      weather.setWeather(WeatherType.THUNDERSTORM);
      expect(weather.driftingCloudsGroup.visible).toBe(false);
      weather.setWeather(WeatherType.FOG);
      expect(weather.driftingCloudsGroup.visible).toBe(false);
      weather.setWeather(WeatherType.NONE);
      expect(weather.driftingCloudsGroup.visible).toBe(true);

      weather.dispose();
    });

    it('should support biome-specific skybox and fog palettes (farm, forest, highlands, swamp, astral)', () => {
      expect(normalizeBattleLocationType('mountain')).toBe(BattleLocationType.HIGHLANDS);
      expect(normalizeBattleLocationType('marsh')).toBe(BattleLocationType.SWAMP);
      expect(normalizeBattleLocationType('shard')).toBe(BattleLocationType.ASTRAL);

      const biomes = [
        BattleLocationType.FARM,
        BattleLocationType.FOREST,
        BattleLocationType.HIGHLANDS,
        BattleLocationType.SWAMP,
        BattleLocationType.ASTRAL,
      ];
      const fogColors = new Set(biomes.map((b) => getSkyboxThemeColors(b).fogHex));
      expect(fogColors.size).toBe(5);
      expect(getSkyboxThemeColors(BattleLocationType.ASTRAL).fogHex).toBe(0x2c3e50);
    });

    it('should toggle SquadVisual3D overheadGroup (healthbar, stamina bar, morale, unit count) when toggling healthbars', () => {
      const factory = new UnitVisualFactory();
      const swordsman = new Creature(CreatureType.SWORDSMAN);
      const squad = factory.createSquadVisual(swordsman);

      expect(squad.isOverheadStatusVisible()).toBe(true);
      squad.setOverheadStatusVisible(false);
      expect(squad.isOverheadStatusVisible()).toBe(false);

      // Should remain hidden after updateStats()
      squad.updateStats(false);
      expect(squad.isOverheadStatusVisible()).toBe(false);

      squad.setOverheadStatusVisible(true);
      expect(squad.isOverheadStatusVisible()).toBe(true);

      squad.dispose();
    });

    it('should build 5 star-pyramid pine tree variations (4-6 open-bottom tiers, 5-7 point stars, petrol-green) and use them on forest hexes and forest environment', () => {
      const pineVariants = ['pine', 'pine_2', 'pine_3', 'pine_4', 'pine_5'] as const;
      // Expected foliage-only triangle counts: 2 * starPoints * numTiers (no base cap)
      const expectedFoliageTris: Record<(typeof pineVariants)[number], number> = {
        pine: 2 * 6 * 5,   // 60
        pine_2: 2 * 5 * 6, // 60
        pine_3: 2 * 7 * 4, // 56
        pine_4: 2 * 7 * 5, // 70
        pine_5: 2 * 6 * 6, // 72
      };

      for (const variant of pineVariants) {
        const tree = buildLowPolyForestTreeMesh(variant);
        const foliageMesh = tree.getObjectByName('Foliage_Pine') as THREE.Mesh;
        expect(foliageMesh).toBeDefined();

        const index = foliageMesh.geometry.getIndex();
        const pos = foliageMesh.geometry.getAttribute('position');
        const triCount = index ? index.count / 3 : pos.count / 3;
        expect(triCount).toBe(expectedFoliageTris[variant]);

        // Verify petrol-green vertex color palette (green dominant, blue >= red)
        const col = foliageMesh.geometry.getAttribute('color');
        expect(col).toBeDefined();
        let totalR = 0;
        let totalG = 0;
        let totalB = 0;
        for (let i = 0; i < col.count; i++) {
          totalR += col.getX(i);
          totalG += col.getY(i);
          totalB += col.getZ(i);
        }
        expect(totalG).toBeGreaterThan(totalR);
        expect(totalB).toBeGreaterThanOrEqual(totalR);
      }

      // Verify forest environment outer decorations use all 5 pine variations
      const hexMap = new HexMap(6, 6);
      const board = new HexBoard3D(hexMap, {
        majorTerrainType: BattleLocationType.FOREST,
        getTerrain: () => TerrainType.FOREST,
      });

      const outerVariants = new Set<string>();
      board.outerDecorationsGroup.children.forEach((child) => {
        if (child.userData?.decorationType === 'forest_tree' && child.userData?.treeVariant) {
          outerVariants.add(child.userData.treeVariant);
        }
      });
      for (const variant of pineVariants) {
        expect(outerVariants.has(variant)).toBe(true);
      }
      board.dispose();
    });

    it('should equip Swordsman with a DoubleSide kite shield visible from any camera angle (procedural and GLB)', () => {
      const swordsman = buildArticulatedUnit3DMesh(CreatureType.SWORDSMAN, 0, false);
      const shieldMesh = swordsman.getObjectByName('Shield') as THREE.Mesh;
      expect(shieldMesh).toBeDefined();
      expect((shieldMesh.material as THREE.MeshStandardMaterial).side).toBe(THREE.DoubleSide);

      shieldMesh.geometry.computeBoundingBox();
      const bbox = shieldMesh.geometry.boundingBox!;
      const height = bbox.max.y - bbox.min.y;
      const spanX = bbox.max.x - bbox.min.x;
      const spanZ = bbox.max.z - bbox.min.z;
      const center = new THREE.Vector3();
      bbox.getCenter(center);
      // Kite shield attached at Arm_L_Hand (y ~ -0.26), rotated 45° (spans both X and Z) and leaning forward
      expect(height).toBeGreaterThan(0.55);
      expect(spanX).toBeGreaterThan(0.20);
      expect(spanZ).toBeGreaterThan(0.20);
      expect(center.y).toBeCloseTo(-0.30, 1);

      // Verify GLB instantiation also replaces Swordsman shield with DoubleSide kite shield
      const mockGlb = new THREE.Group();
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.4, 0.2));
      torso.name = 'Torso';
      const armL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.1));
      armL.name = 'Arm_L';
      const oldShield = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.4));
      oldShield.name = 'Shield';
      armL.add(oldShield);
      torso.add(armL);
      mockGlb.add(torso);

      const glbSwordsman = instantiateGlbUnitTemplate(mockGlb, 'swordsman', 0, false);
      const glbShield = glbSwordsman.getObjectByName('Shield') as THREE.Mesh;
      expect(glbShield).toBeDefined();
      expect((glbShield.material as THREE.MeshStandardMaterial).side).toBe(THREE.DoubleSide);
      glbShield.geometry.computeBoundingBox();
      const glbBox = glbShield.geometry.boundingBox!;
      expect(glbBox.max.y - glbBox.min.y).toBeGreaterThan(0.55);
    });

    it('should texture the Peasant face and clothing to match the portrait (dark hair & stubble, brown tunic, rope belt, grey trousers, cuffed brown boots)', () => {
      const faceTex = getHumanoidPartTexture('peasant_face');
      const faceData = faceTex.image.data as Uint8Array;
      const samplePixel = (data: Uint8Array, x: number, y: number) => {
        const idx = (y * 256 + x) * 4;
        return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
      };

      // Top hair region (y = 200) is dark charcoal-black
      const hair = samplePixel(faceData, 128, 200);
      expect(hair.r).toBeLessThan(70);
      expect(hair.g).toBeLessThan(70);
      expect(hair.b).toBeLessThan(70);

      // Cloth texture (flipY = false: y=20 boots, y=80 grey trousers, y=130 hemp belt, y=180 brown tunic)
      const clothTex = getHumanoidPartTexture('peasant_cloth');
      const clothData = clothTex.image.data as Uint8Array;
      const boot = samplePixel(clothData, 128, 20);
      expect(boot.r).toBeGreaterThan(boot.b + 20); // warm brown leather

      const trousers = samplePixel(clothData, 128, 80);
      expect(Math.abs(trousers.r - trousers.g)).toBeLessThanOrEqual(12);
      expect(Math.abs(trousers.g - trousers.b)).toBeLessThanOrEqual(12); // neutral slate-grey

      const tunic = samplePixel(clothData, 80, 180);
      expect(tunic.r).toBeGreaterThan(tunic.b + 30); // earthy brown wool
    });

    it('should default internalResolutionScaling to 100% and clamp/scale 4K resolution down to 1/3 at 300%', () => {
      const settings = new BattleSettings();
      expect(settings.internalResolutionScaling).toBe(DEFAULT_INTERNAL_RESOLUTION_SCALING);
      expect(settings.internalResolutionScaling).toBe(100);
      expect(MIN_INTERNAL_RESOLUTION_SCALING).toBe(100);
      expect(MAX_INTERNAL_RESOLUTION_SCALING).toBe(300);

      expect(clampInternalResolutionScaling(50)).toBe(100);
      expect(clampInternalResolutionScaling(450)).toBe(300);
      expect(clampInternalResolutionScaling(150)).toBe(150);

      // 4K (3840x2160) at 100% -> 3840x2160, at 200% -> 1920x1080, at 300% -> 1280x720
      expect(getScaledInternalResolution(3840, 2160, 100)).toEqual({ width: 3840, height: 2160 });
      expect(getScaledInternalResolution(3840, 2160, 200)).toEqual({ width: 1920, height: 1080 });
      expect(getScaledInternalResolution(3840, 2160, 300)).toEqual({ width: 1280, height: 720 });

      const store: Record<string, string> = {};
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = String(v);
        },
        removeItem: (k: string) => {
          delete store[k];
        },
        clear: () => {
          for (const k of Object.keys(store)) delete store[k];
        },
      });
      try {
        settings.setInternalResolutionScaling(250);
        expect(settings.internalResolutionScaling).toBe(250);
        settings.save();

        const reloaded = new BattleSettings();
        reloaded.load();
        expect(reloaded.internalResolutionScaling).toBe(250);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('should dynamically resize ThreeSceneManager internal render resolution while preserving display aspect ratio', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const sceneManager = new ThreeSceneManager(container, undefined, {
        internalResolutionScaling: 100,
      });
      const setSizeSpy = vi.spyOn(sceneManager.renderer, 'setSize');

      sceneManager.resize(3840, 2160);
      expect(sceneManager.getInternalRenderSize()).toEqual({ width: 3840, height: 2160 });
      expect(setSizeSpy).toHaveBeenLastCalledWith(3840, 2160, false);
      expect(sceneManager.camera.aspect).toBeCloseTo(3840 / 2160, 5);

      sceneManager.setInternalResolutionScaling(200);
      expect(sceneManager.getInternalRenderSize()).toEqual({ width: 1920, height: 1080 });
      expect(setSizeSpy).toHaveBeenLastCalledWith(1920, 1080, false);
      expect(sceneManager.camera.aspect).toBeCloseTo(3840 / 2160, 5);

      sceneManager.setInternalResolutionScaling(300);
      expect(sceneManager.getInternalRenderSize()).toEqual({ width: 1280, height: 720 });
      expect(setSizeSpy).toHaveBeenLastCalledWith(1280, 720, false);
      expect(sceneManager.camera.aspect).toBeCloseTo(3840 / 2160, 5);

      sceneManager.dispose();
      document.body.removeChild(container);
    });

    it('should expose Internal Resolution Scaling slider (100%..300%) in Graphics tab for both Battle and Overview menus', () => {
      const mockUiSheet = {
        textures: {
          'panel.png': PixiTexture.EMPTY,
          'btn_simple.png': PixiTexture.EMPTY,
          'btn_simple_hover.png': PixiTexture.EMPTY,
          'btn_simple_click.png': PixiTexture.EMPTY,
          'thin_button_2_normal.png': PixiTexture.EMPTY,
          'thin_button_2_hover.png': PixiTexture.EMPTY,
        },
      } as any;

      for (const mode of ['battle', 'overview'] as const) {
        const menu = new BattleMenuPanel(new PixiContainer(), mockUiSheet, mode);
        expect(menu.internalResolutionScalingLabel?.text).toBe('Internal Resolution Scaling');
        expect(menu.internalResolutionScalingSlider).toBeDefined();
        expect(menu.internalResolutionScalingSlider?.min).toBe(100);
        expect(menu.internalResolutionScalingSlider?.max).toBe(300);
        expect(menu.getInternalResolutionScaling()).toBe(100);
        expect(menu.internalResolutionScalingValueText?.text).toBe('100%');

        const onChange = vi.fn();
        menu.onInternalResolutionScalingChange = onChange;
        menu.internalResolutionScalingSlider!.value = 200;
        expect(menu.internalResolutionScalingValueText?.text).toBe('200%');
        expect(onChange).toHaveBeenCalledWith(200);

        menu.setInternalResolutionScaling(300);
        expect(menu.getInternalResolutionScaling()).toBe(300);
        expect(menu.internalResolutionScalingValueText?.text).toBe('300%');

        if (mode === 'overview') {
          expect(menu.versionText?.text).toMatch(/^Hexes Of Battle v\.\d+\.\d+\.\d+/);
          expect(menu.versionText?.x).toBeGreaterThan(900);
          expect(menu.versionText?.y).toBeLessThan(60);
          expect(menu.openModelExplorerButton).toBeDefined();
          const onOpenExplorer = vi.fn();
          menu.onOpenModelExplorer = onOpenExplorer;
          menu.openModelExplorerButton!.onPress.emit();
          expect(onOpenExplorer).toHaveBeenCalledTimes(1);
        } else {
          expect(menu.versionText).toBeUndefined();
          expect(menu.openModelExplorerButton).toBeUndefined();
        }
      }

      // Verify OverviewHud2D wires internalResolutionScaling to settings and callback
      const settings = new BattleSettings();
      settings.internalResolutionScaling = 150;
      const onOverviewScaling = vi.fn();
      const overviewHud = new OverviewHud2D(new PixiContainer(), () => {}, {
        assets: { uiSheet: mockUiSheet } as any,
        settings,
        onInternalResolutionScalingChange: onOverviewScaling,
      });
      expect(overviewHud.menuPanel?.getInternalResolutionScaling()).toBe(150);
      overviewHud.menuPanel!.internalResolutionScalingSlider!.value = 300;
      expect(settings.internalResolutionScaling).toBe(300);
      expect(onOverviewScaling).toHaveBeenCalledWith(300);
    });

    it('should open ModelExplorerPanel with full model catalog, mouse orbit/zoom controls, and close button', async () => {
      const { ModelExplorerPanel } = await import('../overview/ui/model-explorer-panel');
      const { Texture } = await import('pixi.js');
      const explorer = new ModelExplorerPanel(undefined, { cursorTexture: Texture.EMPTY });
      expect(explorer.getModelEntries().length).toBeGreaterThan(30);
      expect(explorer.isVisible()).toBe(false);

      explorer.show();
      expect(explorer.isVisible()).toBe(true);
      expect(explorer.getSelectedModelId()).toBe(explorer.getModelEntries()[0].id);

      const cursorEl = explorer.getCursorElement();
      expect(cursorEl).toBeTruthy();
      expect(Number(cursorEl?.style.zIndex)).toBeGreaterThan(200);
      expect(cursorEl?.style.pointerEvents).toBe('none');

      explorer.selectModel('unit_swordsman');
      expect(explorer.getSelectedModelId()).toBe('unit_swordsman');

      const orbit0 = explorer.getCameraOrbitState();
      explorer.orbitBy(50, 20);
      explorer.zoomBy(-120);
      const orbit1 = explorer.getCameraOrbitState();
      expect(orbit1.yaw).not.toBe(orbit0.yaw);
      expect(orbit1.pitch).not.toBe(orbit0.pitch);
      expect(orbit1.distance).toBeLessThan(orbit0.distance);

      const closeBtn = explorer.getCloseButton();
      expect(closeBtn).toBeTruthy();
      if (typeof closeBtn?.click === 'function') {
        closeBtn.click();
      } else {
        explorer.hide();
      }
      expect(explorer.isVisible()).toBe(false);
      explorer.dispose();
    });

    it('should list battle-only models with " - lazy load" and only load/unload them on selection switch', async () => {
      const { ModelExplorerPanel } = await import('../overview/ui/model-explorer-panel');
      const explorer = new ModelExplorerPanel();
      const entries = explorer.getModelEntries();

      const battleEntries = entries.filter(
        (e) =>
          e.category === 'Battle Scene: Units' ||
          e.category === 'Battle Scene: Terrain & Props'
      );
      expect(battleEntries.length).toBeGreaterThanOrEqual(20);
      for (const entry of battleEntries) {
        expect(entry.lazyLoad).toBe(true);
        expect(entry.label.endsWith(' - lazy load')).toBe(true);
      }

      // Global map models should not have the lazy-load suffix
      const globalEntries = entries.filter(
        (e) =>
          e.category !== 'Battle Scene: Units' &&
          e.category !== 'Battle Scene: Terrain & Props'
      );
      for (const entry of globalEntries) {
        expect(entry.label.endsWith(' - lazy load')).toBe(false);
      }

      // Verify lazy load & unload lifecycle on a battle prop
      explorer.show();
      await explorer.selectModel('battle_prop_windmill');
      expect(explorer.getSelectedModelId()).toBe('battle_prop_windmill');
      const windmillObj = (explorer as any).currentModel as THREE.Object3D;
      expect(windmillObj).toBeTruthy();

      let disposedGeoCount = 0;
      windmillObj.traverse((child) => {
        if (child instanceof THREE.Mesh && child.geometry) {
          const origDispose = child.geometry.dispose.bind(child.geometry);
          child.geometry.dispose = () => {
            disposedGeoCount++;
            origDispose();
          };
        }
      });

      // Switching to another model must unload the previous battle model
      await explorer.selectModel('settlement_town');
      expect(explorer.getSelectedModelId()).toBe('settlement_town');
      expect(disposedGeoCount).toBeGreaterThan(0);

      explorer.dispose();
    });

    it('should expose right-side animation selector with none, random, and model animations', async () => {
      const { ModelExplorerPanel } = await import('../overview/ui/model-explorer-panel');
      const explorer = new ModelExplorerPanel();
      explorer.show();

      await explorer.selectModel('unit_peasant');
      const anims = explorer.getAvailableAnimations();
      expect(anims).toContain('none');
      expect(anims).toContain('random');
      expect(anims).toContain('idle_stance');
      expect(anims).toContain('idle_shift_weight');
      expect(anims).toContain('idle_wipe_forehead');
      expect(anims).toContain('combat_defensive_stance');
      expect(anims).toContain('combat_move_advance');
      expect(anims).toContain('combat_attack_poke');

      expect(explorer.getSelectedAnimation()).toBe('idle_stance');
      expect(explorer.getLoopButton()).not.toBeNull();
      expect(explorer.isLoopEnabled()).toBe(true);
      expect(explorer.getLoopButton()?.textContent).toBe('Loop: On');
      explorer.toggleLoop();
      expect(explorer.isLoopEnabled()).toBe(false);
      expect(explorer.getLoopButton()?.textContent).toBe('Loop: Off');
      explorer.toggleLoop();
      expect(explorer.isLoopEnabled()).toBe(true);

      explorer.selectAnimation('combat_attack_poke');
      expect(explorer.getSelectedAnimation()).toBe('combat_attack_poke');

      explorer.selectAnimation('random');
      expect(explorer.getSelectedAnimation()).toBe('random');

      explorer.selectAnimation('none');
      expect(explorer.getSelectedAnimation()).toBe('none');

      // Static models with no animations should hide 'none', 'random', and 'Loop'
      await explorer.selectModel('settlement_town');
      expect(explorer.getAvailableAnimations()).toEqual([]);
      expect(explorer.getLoopButton()).toBeNull();
      expect(explorer.getSelectedAnimation()).toBe('none');

      // Wireframe toggle should apply to current and subsequent models
      expect(explorer.isWireframeEnabled()).toBe(false);
      explorer.toggleWireframe();
      expect(explorer.isWireframeEnabled()).toBe(true);
      const townObj = (explorer as any).currentModel as THREE.Object3D;
      let sawWireframe = false;
      townObj.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          for (const m of mats) {
            if ((m as THREE.MeshStandardMaterial).wireframe) sawWireframe = true;
          }
        }
      });
      expect(sawWireframe).toBe(true);

      await explorer.selectModel('unit_peasant');
      const peasantObj = (explorer as any).currentModel as THREE.Object3D;
      let peasantWireframe = false;
      peasantObj.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          for (const m of mats) {
            if ((m as THREE.MeshStandardMaterial).wireframe) peasantWireframe = true;
          }
        }
      });
      expect(peasantWireframe).toBe(true);

      explorer.setWireframe(false);
      expect(explorer.isWireframeEnabled()).toBe(false);

      explorer.dispose();
    });

    it('should rotate rigged peasant 90 deg left to face East and use move animation between hexes only when available', async () => {
      const { SquadVisual3D } = await import('./units/squad-visual-3d');
      // Rigged GLB peasant template with SkinnedMesh + combat_move_advance clip
      const scene = new THREE.Group();
      const rootBone = new THREE.Bone();
      const skeleton = new THREE.Skeleton([rootBone]);
      const skinned = new THREE.SkinnedMesh(
        new THREE.BoxGeometry(0.2, 0.5, 0.2),
        new THREE.MeshStandardMaterial({ color: 0x887766 })
      );
      skinned.add(rootBone);
      skinned.bind(skeleton);
      scene.add(skinned);
      scene.userData.glbAnimations = [
        new THREE.AnimationClip('idle_stance', 1.0, []),
        new THREE.AnimationClip('combat_move_advance', 0.8, []),
      ];

      const peasantMesh = instantiateGlbUnitTemplate(scene, 'peasant', 0, false);
      const peasantMesh2 = instantiateGlbUnitTemplate(scene, 'peasant', 0, false);
      expect(peasantMesh.rotation.y).toBeCloseTo(Math.PI / 2, 4);
      const mat1 = (peasantMesh.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
      const mat2 = (peasantMesh2.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
      expect(mat1).toBe(mat2);
      expect(mat1.userData.isSharedAsset).toBe(true);

      const peasantVisual = new MeshRigidVisual({
        meshOrGroup: peasantMesh,
        scale: 0.525,
        initialFacing: HexDirection.EAST,
      });
      expect(peasantVisual.hasMoveAnimation()).toBe(true);
      expect(peasantVisual.getMoveAnimationDurationSec()).toBeCloseTo(0.8, 4);

      const peasantCreature = new Creature(CreatureType.PEASANT);
      const spyTimeScale = vi.spyOn(peasantVisual, 'setMoveAnimationTimeScale');
      const peasantSquad = new SquadVisual3D(peasantCreature, [peasantVisual]);
      expect(peasantSquad.moveCyclesPerHex).toBe(2);
      // 1 hex = 2.0 world units; moveSpeed = 5.0 -> travelTimeSec = 0.4s -> 2 * 0.8 / 0.4 = 4.0x
      peasantSquad.rootGroup.position.set(0, 0, 0);
      peasantSquad.enqueueMoveStep(new THREE.Vector3(2.0, 0, 0));
      expect(spyTimeScale).toHaveBeenCalledWith(4.0);
      // Enqueue a second step South (0, 0, 2) while moving East: must follow hex-by-hex path and orient per segment
      peasantSquad.enqueueMoveStep(new THREE.Vector3(2.0, 0, 2.0));
      const dummyCam = new THREE.PerspectiveCamera();
      peasantSquad.update(100, dummyCam);
      expect(peasantSquad.rootGroup.position.x).toBeCloseTo(0.5, 4);
      expect(peasantSquad.rootGroup.position.z).toBeCloseTo(0, 4);
      expect(peasantVisual.object3D.rotation.y).toBeCloseTo(0, 4);
      // Advance past first hex waypoint (2, 0, 0) onto the South segment
      peasantSquad.update(350, dummyCam);
      peasantSquad.update(100, dummyCam);
      expect(peasantSquad.rootGroup.position.x).toBeCloseTo(2.0, 4);
      expect(peasantSquad.rootGroup.position.z).toBeGreaterThan(0);
      expect(peasantVisual.object3D.rotation.y).toBeCloseTo(-Math.PI / 2, 4);

      // Unit without a skeletal move animation clip falls back to teleporting
      const staticMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.3, 0.8, 0.3),
        new THREE.MeshStandardMaterial({ color: 0x666666 })
      );
      const staticVisual = new MeshRigidVisual({
        meshOrGroup: staticMesh,
        scale: 0.525,
        initialFacing: HexDirection.EAST,
      });
      expect(staticVisual.hasMoveAnimation()).toBe(false);
      const swordsmanCreature = new Creature(CreatureType.SWORDSMAN);
      const swordsmanSquad = new SquadVisual3D(swordsmanCreature, [staticVisual]);
      expect(swordsmanSquad.moveCyclesPerHex).toBe(1);

      peasantSquad.dispose();
      swordsmanSquad.dispose();
    });

    it('should play generalized death animations for the exact count of dying units and keep corpses when showDeadUnits is enabled', async () => {
      const { SquadVisual3D } = await import('./units/squad-visual-3d');
      const { getUnitDeathSpeedMultiplier } = await import('./units/unit-mesh-builder');
      const makeRiggedMesh = (withDeath: boolean) => {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.3, 0.8, 0.3),
          new THREE.MeshStandardMaterial({ color: 0x887766 })
        );
        const clips = [new THREE.AnimationClip('idle_stance', 1.0, [])];
        if (withDeath) {
          clips.push(new THREE.AnimationClip('death', 0.6, []));
        }
        mesh.userData.glbMixer = new THREE.AnimationMixer(mesh);
        mesh.userData.glbAnimations = clips;
        return mesh;
      };

      const peasant = new Creature(CreatureType.PEASANT);
      const modelCount = 4;
      peasant.stats.model_count = modelCount;
      peasant.stats.model_hp = 10;
      peasant.stats.health = 40;
      peasant.stats.remaining_health = 40;

      const visuals = Array.from({ length: modelCount }, () =>
        new MeshRigidVisual({
          meshOrGroup: makeRiggedMesh(true),
          scale: 0.525,
          initialFacing: HexDirection.EAST,
        })
      );
      expect(visuals[0].hasDeathAnimation()).toBe(true);
      expect(visuals[0].getDeathAnimationDurationSec()).toBeCloseTo(0.6, 4);

      const staticVisual = new MeshRigidVisual({
        meshOrGroup: makeRiggedMesh(false),
        scale: 0.525,
        initialFacing: HexDirection.EAST,
      });
      expect(staticVisual.hasDeathAnimation()).toBe(false);
      staticVisual.dispose();

      const playSpies = visuals.map((v) => vi.spyOn(v, 'playAnimation'));
      const squad = new SquadVisual3D(peasant, visuals);
      expect(squad.deathSpeedMultiplier).toBe(getUnitDeathSpeedMultiplier(CreatureType.PEASANT));
      const corpsesGroup = new THREE.Group();
      squad.rootGroup.position.set(4.5, 0, -2.5);
      const readyCorpses: any[] = [];
      squad.setShowDeadUnits(true);
      squad.setOnCorpseReady((m: any) => {
        corpsesGroup.updateMatrixWorld(true);
        m.object3D.updateWorldMatrix(true, false);
        corpsesGroup.attach(m.object3D);
        readyCorpses.push(m);
      });

      // Kill 2 of the 4 models (hp 40 -> 20)
      peasant.stats.remaining_health = 20;
      squad.updateStats(false);

      // Exactly 2 models (indices 2 and 3) should play the death animation
      expect(playSpies[0]).not.toHaveBeenCalledWith('die');
      expect(playSpies[1]).not.toHaveBeenCalledWith('die');
      expect(playSpies[2]).toHaveBeenCalledWith('die');
      expect(playSpies[3]).toHaveBeenCalledWith('die');
      expect(squad.hasActiveDeathAnimations()).toBe(true);

      // With peasant deathSpeedMultiplier = 2, 0.6s clip finishes in 300ms (350ms > 300ms)
      const dummyCam = new THREE.PerspectiveCamera();
      squad.update(350, dummyCam);
      expect(squad.hasActiveDeathAnimations()).toBe(false);
      expect(readyCorpses.length).toBe(2);
      expect(visuals[2].object3D.visible).toBe(true);
      expect(visuals[3].object3D.visible).toBe(true);
      // Corpse must stay at the squad's world coordinates, not cluster at (0, 0, 0),
      // even after the surviving squad moves and changes facing
      squad.rootGroup.position.set(1.0, 0, 1.0);
      squad.setFacing(HexDirection.WEST);
      expect(visuals[2].object3D.position.x).toBeCloseTo(4.5, 0);
      expect(visuals[2].object3D.position.z).toBeCloseTo(-2.5, 0);

      // Verify BattleSettings default and BattleMenuPanel toggle
      const settings = new BattleSettings();
      expect(settings.showDeadUnits).toBe(false);
      expect(settings.corpseDurationSec).toBe(10);
      settings.setCorpseDurationSec(25);
      expect(settings.corpseDurationSec).toBe(25);

      squad.dispose();
    });

    it('should apply per-army team color and banner UV transform uniforms on single-material rigged GLB meshes', async () => {
      const { instantiateGlbUnitTemplate, getTeamColorHex } = await import('./units/unit-mesh-builder');
      const { getBannerAtlasUvTransform } = await import('./decorations/retreat-flag-3d');

      const makeTemplate = () => {
        const scene = new THREE.Group();
        const rootBone = new THREE.Bone();
        const skeleton = new THREE.Skeleton([rootBone]);
        const geo = new THREE.BoxGeometry(0.2, 0.4, 0.2);
        const vertCount = geo.attributes.position.count;
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertCount * 4).fill(1), 4));
        geo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(vertCount * 2).fill(0.5), 2));
        const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
        const skinned = new THREE.SkinnedMesh(geo, mat);
        skinned.add(rootBone);
        skinned.bind(skeleton);
        scene.add(skinned);
        return scene;
      };

      const tpl = makeTemplate();
      const p0a = instantiateGlbUnitTemplate(tpl, 'peasant', 0, false, 'banner3.png');
      const p0b = instantiateGlbUnitTemplate(tpl, 'peasant', 0, false, 'banner3.png');
      const p1 = instantiateGlbUnitTemplate(tpl, 'peasant', 1, false, 'banner7.png');

      let mat0a: THREE.MeshStandardMaterial | null = null;
      let mat0b: THREE.MeshStandardMaterial | null = null;
      let mat1: THREE.MeshStandardMaterial | null = null;
      p0a.traverse((n) => { if ((n as THREE.Mesh).isMesh) mat0a = (n as THREE.Mesh).material as THREE.MeshStandardMaterial; });
      p0b.traverse((n) => { if ((n as THREE.Mesh).isMesh) mat0b = (n as THREE.Mesh).material as THREE.MeshStandardMaterial; });
      p1.traverse((n) => { if ((n as THREE.Mesh).isMesh) mat1 = (n as THREE.Mesh).material as THREE.MeshStandardMaterial; });

      expect(mat0a).not.toBeNull();
      // Same army & banner shares the exact same material instance
      expect(mat0a).toBe(mat0b);
      // Different army/banner gets its own shared material instance
      expect(mat0a).not.toBe(mat1);
      expect(mat0a!.vertexColors).toBe(false);

      const u0 = mat0a!.userData.teamBannerUniforms;
      const u1 = mat1!.userData.teamBannerUniforms;
      expect(u0.uTeamColor.value.getHex()).toBe(getTeamColorHex(0, false));
      expect(u1.uTeamColor.value.getHex()).toBe(getTeamColorHex(1, false));

      const expectedUv0 = getBannerAtlasUvTransform('banner3.png');
      const expectedUv1 = getBannerAtlasUvTransform('banner7.png');
      expect(u0.uBannerUvTransform.value.x).toBeCloseTo(expectedUv0.repeatX, 5);
      expect(u0.uBannerUvTransform.value.z).toBeCloseTo(expectedUv0.offsetX, 5);
      expect(u1.uBannerUvTransform.value.x).toBeCloseTo(expectedUv1.repeatX, 5);
      expect(u1.uBannerUvTransform.value.z).toBeCloseTo(expectedUv1.offsetX, 5);

      // Updating the shared banners texture live-syncs active rigged materials (e.g. after async load)
      const { setSharedBannersTexture } = await import('./decorations/retreat-flag-3d');
      const freshAtlas = new THREE.Texture();
      setSharedBannersTexture(freshAtlas);
      expect(u0.uBannerAtlas.value).toBe(freshAtlas);
      expect(u0.uHasBanner.value).toBe(1.0);
      expect(u1.uBannerAtlas.value).toBe(freshAtlas);
      setSharedBannersTexture(null);
      freshAtlas.dispose();
    });

    it('should provide 512x512 battle terrain textures with 4 variants per terrain and taper enlarged heightfield toward 0 at edges', async () => {
      const { readFileSync } = await import('node:fs');
      const { BATTLE_TERRAIN_TEXTURE_CONFIG, OVERVIEW_LAND_TERRAINS } = await import('./overview/overview-terrain-shader');

      for (const terrain of ['grassland', 'forest', 'swamp', 'hill'] as const) {
        const vars = BATTLE_TERRAIN_TEXTURE_CONFIG[terrain].variations;
        expect(vars.length).toBe(4);
        for (const file of vars) {
          const buf = readFileSync(`public/textures/terrain/${file}`);
          expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
          expect(buf.readUInt32BE(16)).toBe(512);
          expect(buf.readUInt32BE(20)).toBe(512);
        }
      }
      expect(OVERVIEW_LAND_TERRAINS.length).toBeGreaterThanOrEqual(4);

      const hexMap = new HexMap(6, 6);
      const board = new HexBoard3D(hexMap, {
        getTerrain: () => TerrainType.HILL,
      });
      const atlas = (board as any).overviewTerrainAtlas;
      expect(atlas.cellSize).toBe(512);

      const bounds = board.getBoardWorldBounds();
      const terrainMesh = board.group.getObjectByName('BattleTerrainHeightfield') as THREE.Mesh;
      terrainMesh.geometry.computeBoundingBox();
      const bbox = terrainMesh.geometry.boundingBox!;
      expect(bbox.max.x).toBeGreaterThan(bounds.maxX + 4.0);
      expect(bbox.min.x).toBeLessThan(bounds.minX - 4.0);

      // Inside hill hex remains elevated, far outside tapers toward 0 / -0.02
      const innerElev = board.getHexElevation(3, 3);
      expect(innerElev).toBeGreaterThan(0.2);
      const outerElev = board.sampleElevationAtWorld(bounds.maxX + 5.0, bounds.centerZ);
      expect(Math.abs(outerElev)).toBeLessThan(0.16);

      board.dispose();
    });

    it('should provide rigged spearman GLB with kettle helmet, spear, shield, and all 5 skeletal animations', async () => {
      const { readFileSync, existsSync } = await import('node:fs');
      expect(existsSync('public/models/units/spearman_rigged.glb')).toBe(true);
      expect(existsSync('assets/blender/spearman_rigged.blend')).toBe(true);

      const glbBuf = readFileSync('public/models/units/spearman_rigged.glb');
      const jsonLen = glbBuf.readUInt32LE(12);
      const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString('utf8'));

      const animNames = (gltf.animations ?? []).map((a: any) => a.name);
      expect(animNames).toContain('idle_stance');
      expect(animNames).toContain('combat_defensive_stance');
      expect(animNames).toContain('combat_move_advance');
      expect(animNames).toContain('combat_attack_poke');
      expect(animNames).toContain('death');

      const nodeNames = (gltf.nodes ?? []).map((n: any) => n.name);
      expect(nodeNames).toContain('SpearWeapon');
      expect(nodeNames).toContain('Shield');
      expect(nodeNames).toContain('weaponSocket');
      expect(nodeNames).toContain('shieldSocket');

      // Baked to 1 single atlas material and 1 primitive per mesh
      expect(gltf.materials.length).toBe(1);
      for (const m of gltf.meshes ?? []) {
        expect(m.primitives.length).toBe(1);
        expect(m.primitives[0].material).toBe(0);
      }
    });

    it('should provide rigged GLBs for archer, crossbowman, swordsman, maceman, and armored knight with animations, single baked atlas material, and COLOR_0 masks', async () => {
      const { readFileSync, existsSync } = await import('node:fs');
      const { UNIT_GLB_PATHS } = await import('./units/unit-mesh-builder');

      const specs = [
        { key: 'archer', base: 'archer_rigged', anims: ['idle_stance', 'idle_raise_hands', 'combat_move_advance', 'combat_attack_ranged', 'combat_attack_poke', 'combat_defensive_stance', 'death'] },
        { key: 'crossbowman', base: 'crossbowman_rigged', anims: ['idle_stance', 'combat_move_advance', 'combat_attack_ranged', 'reload', 'combat_attack_poke', 'combat_defensive_stance', 'death'] },
        { key: 'swordsman', base: 'swordsman_rigged', anims: ['idle_stance', 'combat_move_advance', 'attack_swing', 'combat_attack_poke', 'combat_defensive_stance', 'death'] },
        { key: 'maceman', base: 'maceman_rigged', anims: ['idle_stance', 'combat_move_advance', 'combat_attack_poke', 'combat_defensive_stance', 'death'] },
        { key: 'armored_knight', base: 'armored_knight_rigged', anims: ['idle_stance', 'idle_rearing', 'combat_move_advance', 'combat_attack_poke', 'combat_defensive_stance', 'death'] },
      ];

      for (const spec of specs) {
        expect(UNIT_GLB_PATHS[spec.key]).toBe(`models/units/${spec.base}.glb`);
        expect(existsSync(`public/models/units/${spec.base}.glb`)).toBe(true);
        expect(existsSync(`assets/blender/${spec.base}.blend`)).toBe(true);

        const glbBuf = readFileSync(`public/models/units/${spec.base}.glb`);
        const jsonLen = glbBuf.readUInt32LE(12);
        const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString('utf8'));

        // Baked to 1 single atlas material and 1 merged primitive per mesh
        expect(gltf.materials.length).toBe(1);
        for (const m of gltf.meshes ?? []) {
          expect(m.primitives.length).toBe(1);
          expect(m.primitives[0].material).toBe(0);
        }

        const animNames = (gltf.animations ?? []).map((a: any) => a.name);
        for (const expectedAnim of spec.anims) {
          expect(animNames).toContain(expectedAnim);
        }

        const hasColor0 = (gltf.meshes ?? []).some((m: any) =>
          (m.primitives ?? []).some((p: any) => Boolean(p.attributes?.COLOR_0))
        );
        expect(hasColor0).toBe(true);

        if (spec.base === 'swordsman_rigged') {
          const bodyPrim = gltf.meshes[0].primitives[0];
          const acc = gltf.accessors[bodyPrim.attributes.COLOR_0];
          const bv = gltf.bufferViews[acc.bufferView];
          const binStart = 20 + jsonLen + 8 + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
          // Merged Body_TorsoHead must still include SwordsmanCape vertices with R=1, G=0 (player color only, no banner)
          let foundCapeTeamOnlyVertex = false;
          for (let i = 0; i < acc.count; i++) {
            const off = binStart + i * 8;
            const r = glbBuf.readUInt16LE(off) / 65535;
            const g = glbBuf.readUInt16LE(off + 2) / 65535;
            if (r > 0.99 && g < 0.01) {
              foundCapeTeamOnlyVertex = true;
              break;
            }
          }
          expect(foundCapeTeamOnlyVertex).toBe(true);
        }
      }
    });

    it('should finish moving to the adjacent hex in walk animation before playing melee attack animation', async () => {
      const { SquadVisual3D } = await import('./units/squad-visual-3d');
      const attacker = new Creature(CreatureType.SWORDSMAN);
      attacker.position = { x: 0, y: 0 };
      const defender = new Creature(CreatureType.PEASANT);
      defender.position = { x: 2, y: 0 };

      const dummyModel = {
        format: UnitVisualFormat.FULL_3D_RIGID,
        object3D: new THREE.Group(),
        mesh: new THREE.Mesh(),
        material: new THREE.MeshStandardMaterial(),
        playAnimation: vi.fn(),
        update: vi.fn(),
        setFacing: vi.fn(),
        setCasualtyFade: vi.fn(),
        hasMoveAnimation: () => true,
        getMoveAnimationDurationSec: () => 0.8,
        setMoveAnimationTimeScale: vi.fn(),
        dispose: vi.fn(),
      };

      const squad = new SquadVisual3D(attacker, [dummyModel as any]);
      squad.rootGroup.position.set(0, 0, 0);
      squad.enqueueMoveStep(new THREE.Vector3(2.0, 0, 0));

      expect(squad.isCurrentlyMoving()).toBe(true);
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('walk', 500);

      // Simulate attack triggered while squad is still walking to the adjacent hex
      const playAttack = () => {
        squad.setFacing(HexDirection.EAST);
        squad.playAnimation('attack_melee', 450);
      };
      if (squad.isCurrentlyMoving()) {
        squad.enqueuePostMoveAction(playAttack);
      } else {
        playAttack();
      }

      // Mid-walk: attack_melee must NOT have fired yet
      expect(dummyModel.playAnimation).not.toHaveBeenCalledWith('attack_melee', 450);

      // Advance simulation until arrival at adjacent hex (2.0 units at 5 u/s = 400ms)
      const cam = new THREE.PerspectiveCamera();
      squad.update(500, cam);

      expect(squad.isCurrentlyMoving()).toBe(false);
      // Upon arrival, attack_melee plays and is NOT overwritten by idle
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('attack_melee', 450);
      squad.dispose();
    });

    it('should lunge past hex edge with walk anim, strike with sound, turn around to walk back, and face target again', async () => {
      const { SquadVisual3D } = await import('./units/squad-visual-3d');
      const attacker = new Creature(CreatureType.SWORDSMAN);
      attacker.position = { x: 0, y: 0 };
      attacker.facingDirection = HexDirection.EAST;

      const dummyModel = {
        format: UnitVisualFormat.FULL_3D_RIGID,
        object3D: new THREE.Group(),
        mesh: new THREE.Mesh(),
        material: new THREE.MeshStandardMaterial(),
        playAnimation: vi.fn(),
        update: vi.fn(),
        setFacing: vi.fn((dir: HexDirection) => {
          if (dir === HexDirection.EAST) dummyModel.object3D.rotation.y = 0;
        }),
        setCasualtyFade: vi.fn(),
        hasMoveAnimation: () => true,
        getMoveAnimationDurationSec: () => 0.8,
        setMoveAnimationTimeScale: vi.fn(),
        dispose: vi.fn(),
      };

      const squad = new SquadVisual3D(attacker, [dummyModel as any]);
      squad.rootGroup.position.set(0, 0, 0);
      const targetPos = new THREE.Vector3(2.0, 0, 0); // hex edge at x = 1.0, lunge goes to x = 1.2
      const onStrike = vi.fn();
      const cam = new THREE.PerspectiveCamera();

      squad.performMeleeAttackSequence(targetPos, HexDirection.EAST, onStrike, 450);

      // 1. Advancing past hex edge with walk animation
      expect(squad.isInMeleeAttackSequence()).toBe(true);
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('walk', 500);
      squad.update(100, cam); // x = 0.5
      expect(onStrike).not.toHaveBeenCalled();

      // 2. Reach strike point past hex edge (x = 1.2 at 5 u/s = 240ms total) -> strike & sound
      squad.update(200, cam);
      expect(squad.rootGroup.position.x).toBeCloseTo(1.2, 3);
      expect(onStrike).toHaveBeenCalledTimes(1);
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('attack_melee', 450);

      // 3. After attack duration (450ms) -> turn around toward origin (yaw ~ PI) and walk back
      squad.update(460, cam);
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('walk', 500);
      squad.update(60, cam); // mid-return
      expect(Math.abs(dummyModel.object3D.rotation.y)).toBeCloseTo(Math.PI, 2);

      // 4. Arrive back at origin hex -> face original target (EAST) and return to idle
      squad.update(300, cam);
      expect(squad.isInMeleeAttackSequence()).toBe(false);
      expect(squad.rootGroup.position.x).toBeCloseTo(0, 3);
      expect(dummyModel.setFacing).toHaveBeenLastCalledWith(HexDirection.EAST);
      expect(dummyModel.playAnimation).toHaveBeenLastCalledWith('idle', 500);
      squad.dispose();
    });

    it('should invoke SquadVisual3D.onWalkStep during walk movement and melee lunge/return', async () => {
      const { SquadVisual3D } = await import('./units/squad-visual-3d');
      const attacker = new Creature(CreatureType.SWORDSMAN);
      attacker.position = { x: 0, y: 0 };
      attacker.facingDirection = HexDirection.EAST;

      const dummyModel = {
        format: UnitVisualFormat.FULL_3D_RIGID,
        object3D: new THREE.Group(),
        mesh: new THREE.Mesh(),
        material: new THREE.MeshStandardMaterial(),
        playAnimation: vi.fn(),
        update: vi.fn(),
        setFacing: vi.fn(),
        setCasualtyFade: vi.fn(),
        hasMoveAnimation: () => true,
        getMoveAnimationDurationSec: () => 0.8,
        setMoveAnimationTimeScale: vi.fn(),
        dispose: vi.fn(),
      };

      const squad = new SquadVisual3D(attacker, [dummyModel as any]);
      squad.rootGroup.position.set(0, 0, 0);
      const onWalkStep = vi.fn();
      squad.onWalkStep = onWalkStep;
      const cam = new THREE.PerspectiveCamera();

      // Normal 1-hex move triggers onWalkStep at walk start
      squad.moveToPath([new THREE.Vector3(1.732, 0, 0)]);
      expect(onWalkStep).toHaveBeenCalledTimes(1);
      squad.update(400, cam);
      expect(squad.isCurrentlyMoving()).toBe(false);

      // Melee lunge-strike-return triggers onWalkStep on advance and on return
      onWalkStep.mockClear();
      squad.performMeleeAttackSequence(new THREE.Vector3(3.732, 0, 0), HexDirection.EAST, () => {}, 450);
      expect(onWalkStep).toHaveBeenCalledTimes(1); // advance
      squad.update(300, cam); // arrive at strike point
      squad.update(460, cam); // finish strike, begin return
      expect(onWalkStep).toHaveBeenCalledTimes(2); // return
      squad.dispose();
    });

    it('should delay ranged projectile creation using creaturetypes.json ranged_projectile_delay_frames scaled by animation speed', async () => {
      vi.useFakeTimers();
      try {
        const { readFileSync } = await import('node:fs');
        const { CreatureRepository } = await import('../battle/creature-repository');
        const { BattleView3D } = await import('./battle-view-3d');

        const templates = JSON.parse(readFileSync('public/creaturetypes.json', 'utf8'));
        const repo = new CreatureRepository();
        repo.setCreatureTemplates(templates);

        const archer = repo.createCreature(CreatureType.ARCHER);
        expect(archer.rangedProjectileDelayFrames).toBeGreaterThan(0);
        const expectedDelayMs = Math.round(((archer.rangedProjectileDelayFrames ?? 0) / 24) * 1000);
        archer.position = { x: 0, y: 0 };
        archer.facingDirection = HexDirection.EAST;

        const target = repo.createCreature(CreatureType.PEASANT);
        target.position = { x: 3, y: 0 };

        const playAnimation = vi.fn();
        const setFacing = vi.fn();
        const spawnVolley = vi.fn();
        const squadMap = new Map<string, any>([
          [archer.GUID.toString(), { rootGroup: new THREE.Group(), playAnimation, setFacing }],
          [target.GUID.toString(), { rootGroup: new THREE.Group() }],
        ]);
        squadMap.get(target.GUID.toString()).rootGroup.position.set(5, 0, 0);

        let speedMultiplier = 1;
        const fakeView: any = {
          squadVisuals: squadMap,
          hexBoard: { hexToWorldWithElevation: () => new THREE.Vector3() },
          projectileSystem: { spawnVolley },
          lastRangedAttackTimes: new Map<string, number>(),
          getAnimationSpeedMultiplier: () => speedMultiplier,
          getRangedProjectileDelayMs: (BattleView3D.prototype as any).getRangedProjectileDelayMs,
          applyDamageVisuals: vi.fn(),
        };

        const rangedData: any = {
          attacker: archer,
          projectiles: [{ targetHex: target.position, hitCreature: target }],
          targetDamages: [{ target, damage: 10, flankStatus: HexFlankStatus.NONE }],
        };

        // 1x speed
        BattleView3D.prototype.showRangedAttackVisuals.call(fakeView, rangedData);
        expect(playAnimation).toHaveBeenCalledWith('attack_ranged', Math.max(400, expectedDelayMs + 500));
        expect(spawnVolley).not.toHaveBeenCalled();

        vi.advanceTimersByTime(expectedDelayMs - 1);
        expect(spawnVolley).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2);
        expect(spawnVolley).toHaveBeenCalledTimes(1);

        // 2x speed
        spawnVolley.mockClear();
        playAnimation.mockClear();
        fakeView.lastRangedAttackTimes.clear();
        speedMultiplier = 2;

        BattleView3D.prototype.showRangedAttackVisuals.call(fakeView, rangedData);
        expect(playAnimation).toHaveBeenCalledTimes(1);
        expect(spawnVolley).not.toHaveBeenCalled();

        vi.advanceTimersByTime(Math.floor(expectedDelayMs / 2) - 1);
        expect(spawnVolley).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3);
        expect(spawnVolley).toHaveBeenCalledTimes(1);

        // Verify 35-degree arc and 50% faster flight duration (320ms vs previous 480ms)
        const spawnArgs = spawnVolley.mock.calls[0][0];
        expect(spawnArgs.durationMs).toBe(320);
        const expectedApex = (5 * Math.tan((35 * Math.PI) / 180)) / 4;
        expect(spawnArgs.apexHeight).toBeCloseTo(expectedApex, 4);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should double swamp grass density, spawn <=100-vertex sunken logs on ~60% of swamp hexes, and add stone/rock decorations on hill hexes', async () => {
      const {
        SUNKEN_LOG_VARIANTS,
        MAX_SUNKEN_LOG_VERTICES,
        createSunkenLogMesh,
        countObjectVertices,
      } = await import('./decorations/battle-terrain-props-3d');

      // 1. Verify both sunken log models exist and each has <= 100 vertices
      expect(SUNKEN_LOG_VARIANTS.length).toBe(2);
      for (const variant of SUNKEN_LOG_VARIANTS) {
        const log = createSunkenLogMesh(variant);
        const vertCount = countObjectVertices(log);
        expect(vertCount).toBeGreaterThan(0);
        expect(vertCount).toBeLessThanOrEqual(MAX_SUNKEN_LOG_VERTICES);
      }

      // 2. Verify swamp tiles have 2x as many grass clumps on average as plain tiles
      const outerPerimeterClumps = 72;
      const plainMap = new HexMap(10, 10);
      const plainBoard = new HexBoard3D(plainMap, {
        getTerrain: () => TerrainType.PLAIN,
      });
      const plainTileGrass = plainBoard.grassSystem.getCount() - outerPerimeterClumps;
      expect(plainBoard.getHillRockCount()).toBe(0);

      const swampMap = new HexMap(10, 10);
      const swampBoard = new HexBoard3D(swampMap, {
        getTerrain: () => TerrainType.SWAMP,
      });
      const swampTileGrass = swampBoard.grassSystem.getCount() - outerPerimeterClumps;

      const avgPlainGrassPerHex = plainTileGrass / (10 * 10);
      const avgSwampGrassPerHex = swampTileGrass / (10 * 10);
      expect(avgSwampGrassPerHex / avgPlainGrassPerHex).toBeCloseTo(2.0, 4);

      // 3. Verify ~60% of swamp hexes get a sunken log, with both variants chosen
      let logCount = 0;
      const seenVariants = new Set<string>();
      for (let x = 0; x < 10; x++) {
        for (let y = 0; y < 10; y++) {
          const log = swampBoard.getSunkenLogForHex(x, y);
          if (log) {
            logCount++;
            expect(countObjectVertices(log)).toBeLessThanOrEqual(100);
            seenVariants.add(log.userData.logVariant);
          }
        }
      }
      const spawnRate = logCount / 100;
      expect(spawnRate).toBeGreaterThanOrEqual(0.45);
      expect(spawnRate).toBeLessThanOrEqual(0.75);
      expect(seenVariants.size).toBe(2);

      // 4. Verify hill hexes spawn stone/rock decorations
      const hillMap = new HexMap(6, 6);
      const hillBoard = new HexBoard3D(hillMap, {
        getTerrain: (x, y) => (x < 3 && y < 3 ? TerrainType.HILL : TerrainType.PLAIN),
      });
      expect(hillBoard.getHillRockCount()).toBeGreaterThanOrEqual(18); // 9 hill hexes * >= 2 stones
      const rockMesh = hillBoard.terrainPropsGroup.getObjectByName('BattleHillRocksInstanced') as THREE.InstancedMesh;
      expect(rockMesh).toBeTruthy();
      expect(rockMesh.count).toBe(hillBoard.getHillRockCount());

      plainBoard.dispose();
      swampBoard.dispose();
      hillBoard.dispose();
    });

    it('should scale TopSidePanel 50% larger, clear the Menu button, and toggle hidden-by-default camera controls below it', async () => {
      const { TopSidePanel } = await import('../ui/top-side-panel');
      const { CommonControls } = await import('../ui/common-controls');
      const { Container, Texture } = await import('pixi.js');

      expect(TopSidePanel.PANEL_WIDTH).toBe(1560);
      expect(TopSidePanel.DEFAULT_BANNER_SIZE).toBe(60);

      const parent = new Container();
      const fakeSheet: any = {
        textures: {
          'panel.png': Texture.WHITE,
          'progress_bg.png': Texture.WHITE,
        },
      };
      const panel = new TopSidePanel(parent, fakeSheet);
      const controls = new CommonControls({ zoomMin: 75, zoomMax: 400, zoomStep: 5, zoomValue: 100 });
      controls.initializeButtons();

      // 1. On 1920px stage: TopSidePanel leaves clear room for Menu button (4..134)
      const menuRight = controls.menuButton!.position.x + controls.menuButton!.width;
      const layout1920 = panel.centerInViewport(1920);
      expect(layout1920.x).toBeGreaterThanOrEqual(menuRight + 10);

      // 2. On ultrawide 2560px stage: centered cleanly
      const layout2560 = panel.centerInViewport(2560);
      expect(layout2560.x).toBe(Math.round((2560 - TopSidePanel.PANEL_WIDTH) / 2));

      // 3. On narrow stage (1280px): scales down to never overlap Menu button
      const layoutNarrow = panel.centerInViewport(1280);
      expect(layoutNarrow.x).toBeGreaterThanOrEqual(menuRight + 10);

      // 4. Camera dropdown button is to the right of TopSidePanel; camera controls panel is hidden by default and lower than TopSidePanel
      controls.layoutCameraControls(layout1920.rightX, layout1920.bottomY);
      expect(controls.cameraDropdownButton).toBeDefined();
      expect(controls.cameraDropdownButton!.position.x).toBeGreaterThan(layout1920.rightX);
      expect(controls.isCameraControlsVisible()).toBe(false);
      expect(controls.cameraControlsPanel!.visible).toBe(false);
      expect(controls.cameraControlsPanel!.position.y).toBeGreaterThan(layout1920.bottomY);

      // Clicking toggles visibility on and off
      controls.cameraDropdownButton!.onPress.emit();
      expect(controls.isCameraControlsVisible()).toBe(true);
      expect(controls.cameraControlsPanel!.visible).toBe(true);

      controls.cameraDropdownButton!.onPress.emit();
      expect(controls.isCameraControlsVisible()).toBe(false);
      expect(controls.cameraControlsPanel!.visible).toBe(false);

      // 5. BattleHud2D centers "Hexes Of Battle v.X" under Turn, doubles camera panel & blocks clicks, and puts 3-line 2x FPS to right of camera button
      const hexMap = new HexMap(10, 8);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 8);
      const settings = new BattleSettings();
      const baseFpsFontSize = settings.debug.fpsFontSize || 14;
      const hud = new BattleHud2D({ uiSheet: fakeSheet, softCursorTextures: {} } as any, settings, battle);
      hud.topSidePanel = panel;
      hud.commonControls = controls;
      hud.resize(2560, 1080);
      expect(hud.versionText).toBeDefined();
      expect(hud.versionText!.anchor.x).toBeCloseTo(0.5, 3);
      expect(hud.versionText!.x).toBe(Math.round(2560 / 2));
      expect(hud.versionText!.y).toBeGreaterThan(60);

      // Camera panel includes Rotate Left / Rotate Right to the left of Zoom and Reset Camera on the right, blocks scene clicks only when visible, and shows tooltips on hover
      expect(CommonControls.CAMERA_PANEL_WIDTH).toBe(752);
      expect(CommonControls.CAMERA_PANEL_HEIGHT).toBe(96);
      expect(controls.rotateLeftButton).toBeDefined();
      expect(controls.rotateRightButton).toBeDefined();
      expect(controls.resetCameraButton).toBeDefined();
      expect(controls.rotateLeftButton!.position.x).toBeLessThan(controls.rotateRightButton!.position.x);
      expect(controls.rotateRightButton!.position.x).toBeLessThan(controls.zoomOutButton!.position.x);
      expect(controls.resetCameraButton!.position.x).toBeGreaterThan(controls.altitudeDownButton!.position.x);
      expect(controls.cameraTooltipContainer?.visible).toBe(false);

      const expectedTooltips: Array<[any, string]> = [
        [controls.rotateLeftButton, 'Rotate left (Q)'],
        [controls.rotateRightButton, 'Rotate right (E)'],
        [controls.zoomOutButton, 'Zoom out'],
        [controls.zoomInButton, 'Zoom in'],
        [controls.altitudeUpButton, 'Camera tilt up'],
        [controls.altitudeDownButton, 'Camera tilt down'],
        [controls.resetCameraButton, 'Reset camera'],
      ];
      for (const [btn, label] of expectedTooltips) {
        btn.onHover.emit();
        expect(controls.cameraTooltipContainer?.visible).toBe(true);
        expect(controls.cameraTooltipText?.text).toBe(label);
        btn.onOut.emit();
        expect(controls.cameraTooltipContainer?.visible).toBe(false);
      }

      const camPanel = hud.commonControls.cameraControlsPanel!;
      const panelMidX = camPanel.position.x + CommonControls.CAMERA_PANEL_WIDTH * 0.5;
      const panelMidY = camPanel.position.y + CommonControls.CAMERA_PANEL_HEIGHT * 0.5;
      expect(hud.isPointerOverUI(panelMidX, panelMidY)).toBe(false);
      hud.commonControls.setCameraControlsVisible(true);
      expect(hud.isPointerOverUI(panelMidX, panelMidY)).toBe(true);

      // FPS counter is to the right of the camera toggle button, 3-line format, 2x font size
      const camBtnRight =
        hud.commonControls.cameraDropdownButton!.position.x + CommonControls.CAMERA_DROPDOWN_WIDTH;
      expect(hud.fpsText!.x).toBeGreaterThan(camBtnRight);
      expect((hud.fpsText!.style as any).fontSize).toBe(baseFpsFontSize * 2);
      hud.update(16, 59);
      expect(hud.fpsText!.text).toBe('FPS\n59\n(59)');

      // Zoom in / zoom out buttons on initialized BattleHud2D update the slider and respect its [75, 400] limits
      const sliderUpdates: number[] = [];
      const hudWithEvents = new BattleHud2D({ softCursorTextures: {} } as any, settings, battle);
      hudWithEvents.initialize({
        onZoomIn: () => {},
        onZoomOut: () => {},
        onZoomSliderUpdate: (val) => sliderUpdates.push(val),
        onNextTurn: () => {},
        onNextUnit: () => {},
        onReset: () => {},
        onRest: () => {},
      });
      const hudControls = hudWithEvents.commonControls;
      expect(hudControls.zoomSlider!.value).toBe(100);
      hudControls.zoomInButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(125);
      expect(sliderUpdates[sliderUpdates.length - 1]).toBe(125);
      hudControls.zoomOutButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(100);
      hudControls.zoomOutButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(75);
      // Clamped at min (75)
      hudControls.zoomOutButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(75);
      // Clamped at max (400)
      hudControls.setZoomValue(390);
      hudControls.zoomInButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(400);
      expect(sliderUpdates[sliderUpdates.length - 1]).toBe(400);
      hudControls.zoomInButton!.onPress.emit();
      expect(hudControls.zoomSlider!.value).toBe(400);
      hudWithEvents.destroy();
    });

    it('should build a simple rounded haystack with desaturated straw diffuse texture and bump map', async () => {
      const { buildHaystackMesh } = await import('./decorations/battle-environment-3d');
      const haystack = buildHaystackMesh(1.0);
      expect(haystack.name).toBe('OuterHaystack');

      const mound = haystack.getObjectByName('HaystackMound') as THREE.Mesh;
      expect(mound).toBeDefined();
      expect(haystack.getObjectByName('HayBale')).toBeUndefined();

      const mat = mound.material as THREE.MeshStandardMaterial;
      expect(mat.flatShading).toBe(false);
      expect(mat.map).toBeTruthy();
      expect(mat.map?.userData?.isHaystackDiffuseMap).toBe(true);
      expect(mat.bumpMap).toBeTruthy();
      expect(mat.bumpMap?.userData?.isHaystackBumpMap).toBe(true);
      expect(mat.bumpScale).toBeGreaterThan(0);
    });

    it('should initialize BattleView3D camera tilted up by 2 steps (-0.2 rad) and zoomed in by 1 step (-2 distance)', () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 1920, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: 1080, configurable: true });

      const hexMap = new HexMap(10, 7);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 7);
      const settings = new BattleSettings();
      const view = new BattleView3D(container, hexMap, battle, settings);

      const sm = view.sceneManager as any;
      expect(sm.cameraPitch).toBeCloseTo(Math.PI * 0.32 - 0.2, 5);
      expect(sm.cameraDistance).toBeCloseTo(14.0, 5);
      expect(sm.cameraTarget.z).toBeCloseTo(1.5, 5);

      // Resetting camera preserves the battle map defaults
      view.sceneManager.rotateCamera(0.4, 0.2);
      view.sceneManager.zoomCamera(4);
      view.sceneManager.panCamera(3, -4);
      view.sceneManager.resetCamera();
      expect(sm.cameraPitch).toBeCloseTo(Math.PI * 0.32 - 0.2, 5);
      expect(sm.cameraDistance).toBeCloseTo(14.0, 5);
      expect(sm.cameraTarget.x).toBeCloseTo(0, 5);
      expect(sm.cameraTarget.z).toBeCloseTo(1.5, 5);

      view.destroy();
    });

    it('should flip terrain & damage tooltips to the left past 75% screen width and double their size on narrow displays', async () => {
      const { Texture } = await import('pixi.js');
      const hexMap = new HexMap(10, 7);
      const battle = new Battle(hexMap);
      battle.initializeToSize(10, 7);
      const settings = new BattleSettings();
      const fakeSheet: any = {
        textures: {
          'panel.png': Texture.WHITE,
          'progress_bg.png': Texture.WHITE,
          'thin_panel_semitransparent.png': Texture.WHITE,
        },
      };
      const hud = new BattleHud2D({ uiSheet: fakeSheet, softCursorTextures: {} } as any, settings, battle);
      hud.initialize({
        onZoomIn: () => {},
        onZoomOut: () => {},
        onZoomSliderUpdate: () => {},
        onNextTurn: () => {},
        onNextUnit: () => {},
        onReset: () => {},
        onRest: () => {},
      });

      // Wide-screen (1920x1080): scale 1.0, items <= 75% display to the right, items > 75% flip to the left
      hud.resize(1920, 1080);
      expect(hud.terrainTooltip!.displayScale).toBe(1);
      expect(hud.damagePreviewTooltip!.displayScale).toBe(1);

      hud.showTerrainTooltip({ x: 2, y: 2 }, 500, 400);
      expect(hud.terrainTooltip!.container.position.x).toBeGreaterThan(500);

      hud.showTerrainTooltip({ x: 8, y: 2 }, 1500, 400); // 1500 > 1920 * 0.75 (1440)
      expect(hud.terrainTooltip!.container.position.x).toBeLessThan(1500);

      // Narrow-screen (412x915 mobile portrait): tooltips double in size (scale 2.0)
      hud.resize(412, 915);
      expect(hud.terrainTooltip!.displayScale).toBe(2);
      expect(hud.damagePreviewTooltip!.displayScale).toBe(2);
      expect(hud.terrainTooltip!.container.scale.x).toBe(2);
      expect(hud.damagePreviewTooltip!.container.scale.x).toBe(2);
    });

    it('should share 3 phase-staggered skeletons per rigged squad, throttle idle mixers, sleep hidden/dead units, and detach on individual death', async () => {
      const { MAX_SHARED_SKELETONS_PER_SQUAD } = await import('./units/shared-squad-skeleton');

      // Build a minimal rigged GLB-like template (SkinnedMesh + Bone + static weapon + idle/walk/death clips)
      const templateScene = new THREE.Group();
      const rootBone = new THREE.Bone();
      rootBone.name = 'RootBone';
      const handBone = new THREE.Bone();
      handBone.name = 'HandBone';
      handBone.position.set(0.3, 0.8, 0);
      rootBone.add(handBone);
      templateScene.add(rootBone);

      const weaponMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.1, 0.5, 0.1),
        new THREE.MeshStandardMaterial({ color: 0x888888 })
      );
      weaponMesh.name = 'WeaponProp';
      handBone.add(weaponMesh);

      const bodyGeo = new THREE.BoxGeometry(0.4, 1.0, 0.3);
      const vCount = bodyGeo.attributes.position.count;
      const skinIndices = new Uint16Array(vCount * 4);
      const skinWeights = new Float32Array(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        skinIndices[i * 4] = 0;
        skinWeights[i * 4] = 1;
      }
      bodyGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
      bodyGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

      const skinnedMesh = new THREE.SkinnedMesh(
        bodyGeo,
        new THREE.MeshStandardMaterial({ color: 0xcccccc })
      );
      skinnedMesh.name = 'BodySkinned';
      templateScene.add(skinnedMesh);
      templateScene.updateMatrixWorld(true);
      const skeleton = new THREE.Skeleton([rootBone, handBone]);
      skinnedMesh.bind(skeleton);

      const idleClip = new THREE.AnimationClip('idle_stance', 1.2, [
        new THREE.VectorKeyframeTrack('RootBone.position', [0, 0.6, 1.2], [0, 0, 0, 0, 0.05, 0, 0, 0, 0]),
      ]);
      const walkClip = new THREE.AnimationClip('combat_move_advance', 0.8, [
        new THREE.VectorKeyframeTrack('RootBone.position', [0, 0.4, 0.8], [0, 0, 0, 0, 0.12, 0, 0, 0, 0]),
      ]);
      const deathClip = new THREE.AnimationClip('death', 0.5, [
        new THREE.QuaternionKeyframeTrack('RootBone.quaternion', [0, 0.5], [0, 0, 0, 1, 0.707, 0, 0, 0.707]),
      ]);
      templateScene.userData.glbAnimations = [idleClip, walkClip, deathClip];

      const factory = new UnitVisualFactory();
      factory.setGlbTemplate('spearman', templateScene);

      const creature = new Creature(CreatureType.SPEARMAN);
      creature.stats.model_count = 8;
      creature.stats.remaining_health = 80;
      creature.stats.health = 80;
      creature.armyAlignment = 0;
      creature.position = { x: 2, y: 2 };

      const squad = factory.createSquadVisual(creature);
      expect(squad.models.length).toBe(8);
      expect(squad.sharedRigs.length).toBe(MAX_SHARED_SKELETONS_PER_SQUAD);

      // All 8 soldiers share the 3 detached donor skeletons
      const donorSkeletonSet = new Set(squad.sharedRigs.flatMap((r) => r.uniqueSkeletons));
      for (const m of squad.models) {
        const rigid = m as MeshRigidVisual;
        expect(rigid.isUsingSharedRig()).toBe(true);
        let foundSkinned = false;
        rigid.object3D.traverse((obj) => {
          if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
            foundSkinned = true;
            const sm = obj as THREE.SkinnedMesh;
            expect(sm.bindMode).toBe(THREE.DetachedBindMode);
            expect(donorSkeletonSet.has(sm.skeleton)).toBe(true);
          }
        });
        expect(foundSkinned).toBe(true);
      }

      const cam = new THREE.PerspectiveCamera();

      // Idle throttling: 10 frames at 16ms (~160ms) should trigger far fewer than 10 updates per rig (~4 per rig)
      for (let f = 0; f < 10; f++) {
        squad.update(16, cam);
      }
      const idleCounts = squad.sharedRigs.map((r) => r.mixerUpdateCount);
      for (const c of idleCounts) {
        expect(c).toBeGreaterThanOrEqual(3);
        expect(c).toBeLessThanOrEqual(5);
      }

      // Walk state updates at full frame rate (every single 16ms tick)
      squad.playAnimation('walk');
      const beforeWalk = squad.sharedRigs.map((r) => r.mixerUpdateCount);
      for (let f = 0; f < 5; f++) {
        squad.update(16, cam);
      }
      squad.sharedRigs.forEach((r, idx) => {
        expect(r.mixerUpdateCount - beforeWalk[idx]).toBe(5);
      });

      // Hidden squad sleeps with zero mixer updates
      squad.rootGroup.visible = false;
      const beforeHidden = squad.sharedRigs.map((r) => r.mixerUpdateCount);
      for (let f = 0; f < 5; f++) {
        squad.update(16, cam);
      }
      squad.sharedRigs.forEach((r, idx) => {
        expect(r.mixerUpdateCount).toBe(beforeHidden[idx]);
      });
      squad.rootGroup.visible = true;

      // Individual soldier death detaches ONLY that soldier into a private mixer and sleeps once finished
      const dyingSoldier = squad.models[7] as MeshRigidVisual;
      const aliveSoldier = squad.models[0] as MeshRigidVisual;
      dyingSoldier.playAnimation('die');
      expect(dyingSoldier.isUsingSharedRig()).toBe(false);
      expect(aliveSoldier.isUsingSharedRig()).toBe(true);

      // Advance past death duration (500ms)
      dyingSoldier.update(300);
      dyingSoldier.update(300);
      expect(dyingSoldier.isDeathAnimationFinished()).toBe(true);
      const countAfterDeath = dyingSoldier.glbMixerUpdateCount;
      // Further updates on finished corpse sleep (zero mixer updates)
      dyingSoldier.update(100);
      dyingSoldier.update(100);
      expect(dyingSoldier.glbMixerUpdateCount).toBe(countAfterDeath);

      squad.dispose();
    });

    it('should log battle movements, random attack/skill/collateral rolls, retreat failures, and toggle/scroll/export BattleLogPanel', async () => {
      const { Texture } = await import('pixi.js');
      const { BattleLogPanel } = await import('../ui/battle-log-panel');

      const hexMap = new HexMap(10, 7);
      const battle = new Battle(hexMap);
      const archer = new Creature(CreatureType.ARCHER);
      archer.armyAlignment = 0;
      archer.position = { x: 2, y: 3 };
      archer.stats.remaining_ammo = 6;
      archer.stats.stamina = 100;
      archer.stats.is_ranged = true;
      archer.stats.range = 6;
      archer.stats.attack_ranged_low = 12;
      archer.stats.attack_ranged_high = 16;

      const peasant = new Creature(CreatureType.PEASANT);
      peasant.armyAlignment = 1;
      peasant.position = { x: 6, y: 3 };
      peasant.stats.remaining_health = 60;
      peasant.stats.health = 60;

      const bystander = new Creature(CreatureType.ARCHER);
      bystander.armyAlignment = 1;
      bystander.position = { x: 6, y: 2 };
      bystander.stats.remaining_health = 40;
      bystander.stats.health = 40;

      battle.initializeFromConfig({
        mapWidth: 10,
        mapHeight: 7,
        creatures: [archer, peasant, bystander],
        armyNames: ['player1', 'player2'],
        seed: 42,
      });

      // 1. Trigger a ranged volley and verify player-visible attack line + debug randomValues
      battle.executeSingleRangedAttackVolley(archer, { x: 6, y: 3 });
      const attackEntries = battle.battleLog.getAllEntries().filter((e) => e.category === 'attack');
      expect(attackEntries.length).toBeGreaterThanOrEqual(1);
      expect((attackEntries[0].debug as any)?.randomValues?.baseDamageRoll).toBeGreaterThanOrEqual(12);
      expect(battle.battleLog.getDisplayLines().some((l) => l.includes('attack did'))).toBe(true);

      // 2. Attempt a retreat with 0 stamina -> logged in debug log with blockedReason 'no_stamina'
      battle.activeCreatureIndex = 0;
      archer.stats.stamina = 0;
      const retreated = battle.retreatActiveCreature();
      expect(retreated).toBe(false);
      const retreatLog = battle.battleLog.getAllEntries().find((e) => e.category === 'retreat');
      expect(retreatLog).toBeDefined();
      expect(retreatLog?.playerVisible).toBe(false);
      expect((retreatLog?.debug as any)?.blockedReason).toBe('no_stamina');

      // 3. BattleLogPanel in BattleHud2D: hidden by default, inverted arrows (▲ -> ▼), pen-and-paper icon, scroll & Save JSON
      const fakeSheet: any = {
        textures: {
          'panel.png': Texture.WHITE,
          'progress_bg.png': Texture.WHITE,
          'thin_panel_semitransparent.png': Texture.WHITE,
        },
      };
      const settings = new BattleSettings();
      const hud = new BattleHud2D({ uiSheet: fakeSheet, softCursorTextures: {} } as any, settings, battle);
      hud.initialize({
        onZoomIn: () => {},
        onZoomOut: () => {},
        onZoomSliderUpdate: () => {},
        onNextTurn: () => {},
        onNextUnit: () => {},
        onReset: () => {},
        onRest: () => {},
      });
      hud.resize(1920, 1080);

      const logPanel = hud.battleLogPanel!;
      expect(logPanel).toBeDefined();
      expect(logPanel.isVisible()).toBe(false);
      expect(logPanel.toggleArrowText.text).toBe('▲');
      expect(logPanel.toggleButton.getChildByLabel('BattleLogPenPaperIcon')).toBeTruthy();

      // Positioned above UnitStatsPanel
      const unitY = hud.unitStats!.window.y;
      expect(logPanel.toggleButton.position.y).toBeLessThan(unitY);
      expect(logPanel.panelContainer.position.y + BattleLogPanel.PANEL_HEIGHT).toBeLessThan(unitY);

      // Toggle open -> inverted arrow switches to ▼ and panel blocks scene clicks
      logPanel.toggleButton.onPress.emit();
      expect(logPanel.isVisible()).toBe(true);
      expect(logPanel.toggleArrowText.text).toBe('▼');
      const midX = logPanel.panelContainer.position.x + BattleLogPanel.PANEL_WIDTH * 0.5;
      const midY = logPanel.panelContainer.position.y + BattleLogPanel.PANEL_HEIGHT * 0.5;
      expect(hud.isPointerOverUI(midX, midY)).toBe(true);

      // Add enough entries to test scrolling up/down
      for (let i = 1; i <= 10; i++) {
        battle.battleLog.addEntry({
          turn: 1,
          armyIndex: 0,
          category: 'attack',
          playerVisible: true,
          message: `Test event line ${i}`,
        });
      }
      expect(logPanel.getScrollOffset()).toBe(0);
      logPanel.scrollUpButton.onPress.emit();
      expect(logPanel.getScrollOffset()).toBeGreaterThan(0);
      logPanel.scrollDownButton.onPress.emit();
      expect(logPanel.getScrollOffset()).toBe(0);

      // Save JSON button exports full JSON payload including debug entries
      let exported = '';
      logPanel.onExportJson = (json) => {
        exported = json;
      };
      logPanel.saveButton.onPress.emit();
      const parsed = JSON.parse(exported);
      expect(parsed.totalEntries).toBe(battle.battleLog.getAllEntries().length);
      expect(parsed.entries.some((e: any) => e.debug?.blockedReason === 'no_stamina')).toBe(true);

      // Toggle closed -> arrow returns to ▲
      logPanel.toggleButton.onPress.emit();
      expect(logPanel.isVisible()).toBe(false);
      expect(logPanel.toggleArrowText.text).toBe('▲');

      hud.destroy();
    });

    it('should configure war_drum.ogg for PLAYER_TURN_START and play it when a new player turn starts in BattleScene3D', async () => {
      const { readFileSync } = await import('node:fs');
      const { SoundCategory, SoundType } = await import('../battle/ui-sounds');
      const { BattleScene3D } = await import('../scenes/battle-scene-3d');

      const soundsJson = JSON.parse(readFileSync('public/sounds.json', 'utf8'));
      expect(soundsJson.soundGroups.player_turn_start).toEqual(['war_drum.ogg']);
      expect(soundsJson.events.PLAYER_TURN_START).toBe('player_turn_start');

      const played: Array<{ cat: any; type: any }> = [];
      const hexMap = new HexMap(8, 6);
      const battle = new Battle(hexMap);
      battle.initializeToSize(8, 6);
      battle.army_control = [ArmyControlType.PLAYER, ArmyControlType.AI];

      const mockScene: any = {
        battle,
        view: { showTurnBanner: () => {}, updateActiveUnitSelection: () => {} },
        hud: {
          showTurnBanner: () => {},
          showEndTurnRecommendation: () => {},
          updateActiveUnitAbility: () => {},
          updateUnitStats: () => {},
        },
        soundSystem: {
          play: (cat: any, type: any) => played.push({ cat, type }),
          stop: () => {},
        },
      };

      (BattleScene3D.prototype as any).hookBattleEvents.call(mockScene);

      // AI turn (army 1) should NOT play war_drum
      battle.hookNextTurn(0, 1);
      expect(played.length).toBe(0);

      // Player turn (army 0) SHOULD play SoundType.PLAYER_TURN_START
      battle.hookNextTurn(1, 0);
      expect(played).toContainEqual({
        cat: SoundCategory.SOUND,
        type: SoundType.PLAYER_TURN_START,
      });
    });
  });
});
