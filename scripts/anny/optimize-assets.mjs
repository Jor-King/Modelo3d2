import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const BODY_MODEL_VERSION = '1.0.0';

async function main() {
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;

  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });

  const targets = [
    {
      glb: 'public/anny/anny_male_pca.glb',
      cfg: 'public/anny/anny-pca.config.json',
      slots: 'public/anny/anny-body-slots.json',
    },
    {
      glb: 'public/anny/anny_female_pca.glb',
      cfg: 'public/anny/anny-female-pca.config.json',
      slots: 'public/anny/anny-female-body-slots.json',
    },
  ];

  for (const t of targets) {
    const glbPath = path.resolve(t.glb);
    const beforeGlb = fs.statSync(glbPath).size;
    const doc = await io.read(glbPath);
    doc.createExtension(EXTMeshoptCompression)
      .setRequired(true)
      .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
    await io.write(glbPath, doc);
    const afterGlb = fs.statSync(glbPath).size;

    const cfgPath = path.resolve(t.cfg);
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.bodyModelVersion = BODY_MODEL_VERSION;
    if (cfg.mesh) cfg.mesh.fileSizeBytes = afterGlb;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));

    const slotsPath = path.resolve(t.slots);
    const slots = JSON.parse(fs.readFileSync(slotsPath, 'utf8'));
    slots.bodyModelVersion = BODY_MODEL_VERSION;
    fs.writeFileSync(slotsPath, JSON.stringify(slots));

    console.log(
      `${t.glb}: ${(beforeGlb / 1024).toFixed(1)} KB -> ${(afterGlb / 1024).toFixed(1)} KB`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
