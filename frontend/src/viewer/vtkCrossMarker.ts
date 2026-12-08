/**
 * 3D（vtk）の中の位置の目印（球と患者軸 3 本の線）。ボリュームに隠れないように、カメラを共有する上の層へ描く。
 */
import vtkRenderer from "@kitware/vtk.js/Rendering/Core/Renderer";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import vtkLineSource from "@kitware/vtk.js/Filters/Sources/LineSource";
import type { Vec3 } from "./mprCrossPoint";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface CrossMarker {
  setCenter(p: Vec3 | null): void;
  setVisible(on: boolean): void;
  destroy(): void;
}

/** @param colors X・Y・Z 軸の線の色（0..255）。 */
export function createCrossMarker(
  parts: { renderer: any; render: () => void },
  radiusMm: number,
  colors: readonly (readonly [number, number, number])[],
): CrossMarker {
  const base: any = parts.renderer;
  const renderWindow: any = base.getRenderWindow();
  const layer: any = vtkRenderer.newInstance();
  if (renderWindow.getNumberOfLayers() < 2) renderWindow.setNumberOfLayers(2);
  layer.setLayer(1);
  layer.setInteractive(false);
  layer.setActiveCamera(base.getActiveCamera());
  renderWindow.addRenderer(layer);

  const made: any[] = [];
  const actorFor = (source: any, rgb: readonly number[]) => {
    const mapper: any = vtkMapper.newInstance();
    mapper.setInputConnection(source.getOutputPort());
    const actor: any = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setColor(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    actor.getProperty().setLighting(false);
    layer.addActor(actor);
    made.push(source, mapper, actor);
    return actor;
  };

  const sphere: any = vtkSphereSource.newInstance({ radius: radiusMm, thetaResolution: 16, phiResolution: 16 });
  const sphereActor = actorFor(sphere, [255, 64, 255]);
  const arm = radiusMm * 8;
  const lines = [0, 1, 2].map((axis) => {
    const source: any = vtkLineSource.newInstance();
    return { axis, source, actor: actorFor(source, colors[axis]) };
  });
  const actors = [sphereActor, ...lines.map((l) => l.actor)];

  let center: Vec3 | null = null;
  let visible = true;
  const apply = () => {
    actors.forEach((a) => a.setVisibility(visible && center !== null));
    if (center) {
      sphere.setCenter(center[0], center[1], center[2]);
      for (const l of lines) {
        const a: Vec3 = [...center];
        const b: Vec3 = [...center];
        a[l.axis] -= arm;
        b[l.axis] += arm;
        l.source.setPoint1(a[0], a[1], a[2]);
        l.source.setPoint2(b[0], b[1], b[2]);
      }
    }
    parts.render();
  };
  apply();

  return {
    setCenter(p) {
      center = p;
      apply();
    },
    setVisible(on) {
      visible = on;
      apply();
    },
    destroy() {
      try {
        renderWindow.removeRenderer(layer);
        made.reverse().forEach((o) => o.delete?.());
        layer.delete();
      } catch {
        /* ビュー破棄済みなら無視 */
      }
    },
  };
}
