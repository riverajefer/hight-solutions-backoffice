/**
 * Fusión de áreas de producción duplicadas.
 *
 * Contexto
 * --------
 * En producción conviven áreas que son la misma con otra escritura: «Diseño» y
 * «diseño», «DTF Textil» y «dtf textil», «DTF UV» y «dtf uv», «Rigidos» y
 * «rigidos» (UNIQUE de `name` compara texto exacto). Además de partir la venta
 * en dos filas en cualquier reporte por área, rompen la creación de OP desde
 * DTF: `dtf.service` busca el área con `findFirst` + `contains` sin distinguir
 * mayúsculas, y con dos candidatas puede elegir la inactiva.
 *
 * Qué hace, por cada par «se queda | se borra»
 * --------------------------------------------
 * 1. Ítems de OP, cotización, OT y OG (tablas de unión con PK compuesta):
 *    - si el ítem ya tiene el área que se queda, se borra su fila del duplicado;
 *    - si no, la fila pasa al área que se queda.
 * 2. Cargos del duplicado:
 *    - si el área que se queda ya tiene un cargo con el mismo nombre exacto
 *      (UNIQUE name+área), los usuarios y empleados pasan a ese y el cargo del
 *      duplicado se borra;
 *    - si no, el cargo se mueve de área.
 * 3. Máquinas: pasan al área que se queda.
 * 4. Borra el área duplicada, que ya no tiene referencias.
 *
 * Cada par va en su propia transacción. La auditoría (`audit_logs`, model
 * ProductionArea, action MERGE) guarda la fila borrada y los IDs tocados,
 * suficiente para deshacerlo a mano.
 *
 * Solo se toca el área por ID; nombres y estado activo del área que se queda no
 * cambian. Si el área que se queda está inactiva y el duplicado activo, el
 * script se niega: activarla es una decisión de catálogo, no de esta fusión.
 *
 * Uso
 * ---
 *   npx ts-node scripts/merge-duplicate-production-areas.ts --env=production \
 *     --merge="Diseño|diseño" --merge="DTF Textil|dtf textil"
 *   ... --apply                         escribe (por defecto solo simula)
 *   ... --duplicates                    agrega los pares de nombre normalizado
 *                                       igual (ver detectPairs para cuál se queda)
 *
 * Opciones
 *   --merge="<se queda>|<se borra>"  nombres exactos; se puede repetir
 *   --duplicates                     detecta los duplicados por nombre normalizado
 *   --apply                          escribe
 *   --env=<nombre>                   archivo .env.<nombre> del que leer DATABASE_URL
 *
 * Es idempotente: un par cuyo duplicado ya no existe se salta.
 */
import * as fs from 'fs';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient, Prisma, ProductionArea } from '../src/generated/prisma';
import { normName } from '../src/common/utils/normalize.util';

const APPLY = process.argv.includes('--apply');
const DETECT = process.argv.includes('--duplicates');
const ENV =
  process.argv.find((a) => a.startsWith('--env='))?.slice('--env='.length) ?? 'development';
const MERGE_ARGS = process.argv
  .filter((a) => a.startsWith('--merge='))
  .map((a) => a.slice('--merge='.length));

/** Tablas de unión ítem ↔ área. Columnas sin @map: van entre comillas. */
const JOIN_TABLES = [
  { table: 'order_item_production_areas', item: 'orderItemId', label: 'ítems de OP' },
  { table: 'quote_item_production_areas', item: 'quoteItemId', label: 'ítems de cotización' },
  { table: 'work_order_item_production_areas', item: 'workOrderItemId', label: 'ítems de OT' },
  { table: 'expense_order_item_production_areas', item: 'expenseOrderItemId', label: 'ítems de OG' },
] as const;

function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    console.log(`Usando DATABASE_URL del entorno (no se lee .env.${ENV}).`);
    return process.env.DATABASE_URL;
  }
  const envPath = path.resolve(__dirname, '..', `.env.${ENV}`);
  if (!fs.existsSync(envPath)) {
    console.error(`❌ No se encontró ${envPath}`);
    process.exit(1);
  }
  const match = fs
    .readFileSync(envPath, 'utf8')
    .match(/^DATABASE_URL\s*=\s*['"]?([^'"\n]+?)['"]?\s*$/m);
  if (!match) {
    console.error(`❌ ${envPath} no define DATABASE_URL`);
    process.exit(1);
  }
  return match[1];
}

const pool = new Pool({ connectionString: resolveDatabaseUrl(), max: 2 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

type Area = ProductionArea;
type Client = Prisma.TransactionClient | PrismaClient;

async function orderItemCount(areaId: string): Promise<number> {
  return prisma.orderItemProductionArea.count({ where: { productionAreaId: areaId } });
}

/**
 * Pares por nombre normalizado igual. Se queda la activa; entre activas, la de
 * más ítems de OP; a igual número, la más antigua.
 */
async function detectPairs(): Promise<Array<[string, string]>> {
  const areas = await prisma.productionArea.findMany({ orderBy: { createdAt: 'asc' } });
  const groups = new Map<string, Area[]>();
  for (const a of areas) {
    const key = normName(a.name);
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const pairs: Array<[string, string]> = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ranked = await Promise.all(group.map(async (a) => ({ a, n: await orderItemCount(a.id) })));
    // Estable: a igual número de ítems gana el más antiguo (ya vienen ordenados).
    ranked.sort((x, y) => Number(y.a.isActive) - Number(x.a.isActive) || y.n - x.n);
    const [winner, ...losers] = ranked;
    for (const l of losers) pairs.push([winner.a.name, l.a.name]);
  }
  return pairs;
}

function parsePair(raw: string): [string, string] {
  const parts = raw.split('|');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    console.error(`❌ --merge="${raw}" no tiene la forma "<se queda>|<se borra>".`);
    process.exit(1);
  }
  return [parts[0], parts[1]];
}

/** Ítems del duplicado que ya tienen el área que se queda (su fila se borra). */
async function joinPlan(db: Client, keepId: string, dropId: string) {
  return Promise.all(
    JOIN_TABLES.map(async (t) => {
      const rows = await db.$queryRawUnsafe<Array<{ item: string; dup: boolean }>>(
        `SELECT d."${t.item}" AS item,
                EXISTS (SELECT 1 FROM ${t.table} k
                        WHERE k."${t.item}" = d."${t.item}" AND k."productionAreaId" = $1) AS dup
           FROM ${t.table} d
          WHERE d."productionAreaId" = $2`,
        keepId,
        dropId,
      );
      return {
        ...t,
        moved: rows.filter((r) => !r.dup).map((r) => r.item),
        deduped: rows.filter((r) => r.dup).map((r) => r.item),
      };
    }),
  );
}

async function mergePair(keepName: string, dropName: string): Promise<boolean> {
  const [keep, drop] = await Promise.all([
    prisma.productionArea.findUnique({ where: { name: keepName } }),
    prisma.productionArea.findUnique({ where: { name: dropName } }),
  ]);
  console.log(`\n«${dropName}» → «${keepName}»`);
  if (!drop) {
    console.log('  ✓ El duplicado ya no existe: nada que fusionar.');
    return true;
  }
  if (!keep) {
    console.error(`  ❌ No existe «${keepName}», el área que debería quedarse.`);
    return false;
  }
  if (keep.id === drop.id) {
    console.error('  ❌ Las dos son la misma área.');
    return false;
  }
  if (!keep.isActive && drop.isActive) {
    console.error(
      `  ❌ «${keepName}» está inactiva y «${dropName}» activa. Activa primero la que se queda o invierte el par.`,
    );
    return false;
  }

  const [joins, dropCargos, keepCargos, machines] = await Promise.all([
    joinPlan(prisma, keep.id, drop.id),
    prisma.cargo.findMany({ where: { productionAreaId: drop.id } }),
    prisma.cargo.findMany({ where: { productionAreaId: keep.id } }),
    prisma.machine.findMany({ where: { productionAreaId: drop.id }, select: { id: true } }),
  ]);
  const keepCargoByName = new Map(keepCargos.map((c) => [c.name, c]));
  const cargoMerges = dropCargos
    .filter((c) => keepCargoByName.has(c.name))
    .map((c) => ({ from: c, to: keepCargoByName.get(c.name)! }));
  const cargoMoves = dropCargos.filter((c) => !keepCargoByName.has(c.name));

  console.log(`  Se queda: ${keep.id}${keep.isActive ? '' : ' (inactiva)'}`);
  console.log(`  Se borra: ${drop.id}${drop.isActive ? '' : ' (inactiva)'}`);
  for (const j of joins) {
    if (j.moved.length || j.deduped.length) {
      console.log(`  ${j.label}: ${j.moved.length} pasan, ${j.deduped.length} ya tenían el área (se quita la repetida)`);
    }
  }
  console.log(`  Cargos a mover: ${cargoMoves.map((c) => c.name).join(', ') || '—'}`);
  console.log(
    `  Cargos a fusionar: ${cargoMerges.map((m) => `${m.from.name} → ${m.to.id}`).join(', ') || '—'}`,
  );
  console.log(`  Máquinas a mover: ${machines.length}`);

  if (!APPLY) return true;

  await prisma.$transaction(async (tx) => {
    // Se vuelve a calcular dentro de la transacción: entre la simulación y aquí
    // alguien pudo asignar áreas en la app.
    const live = await joinPlan(tx, keep.id, drop.id);
    for (const t of live) {
      await tx.$executeRawUnsafe(
        `DELETE FROM ${t.table} d
          WHERE d."productionAreaId" = $2
            AND EXISTS (SELECT 1 FROM ${t.table} k
                        WHERE k."${t.item}" = d."${t.item}" AND k."productionAreaId" = $1)`,
        keep.id,
        drop.id,
      );
      await tx.$executeRawUnsafe(
        `UPDATE ${t.table} SET "productionAreaId" = $1 WHERE "productionAreaId" = $2`,
        keep.id,
        drop.id,
      );
    }

    const cargoUserIds: Record<string, string[]> = {};
    const cargoEmployeeIds: Record<string, string[]> = {};
    for (const { from, to } of cargoMerges) {
      const [users, employees] = await Promise.all([
        tx.user.findMany({ where: { cargoId: from.id }, select: { id: true } }),
        tx.employee.findMany({ where: { cargoId: from.id }, select: { id: true } }),
      ]);
      cargoUserIds[from.id] = users.map((u) => u.id);
      cargoEmployeeIds[from.id] = employees.map((e) => e.id);
      await tx.user.updateMany({ where: { cargoId: from.id }, data: { cargoId: to.id } });
      await tx.employee.updateMany({ where: { cargoId: from.id }, data: { cargoId: to.id } });
      await tx.cargo.delete({ where: { id: from.id } });
    }
    await tx.cargo.updateMany({
      where: { productionAreaId: drop.id },
      data: { productionAreaId: keep.id },
    });
    await tx.machine.updateMany({
      where: { productionAreaId: drop.id },
      data: { productionAreaId: keep.id },
    });

    await tx.auditLog.create({
      data: {
        model: 'ProductionArea',
        action: 'MERGE',
        recordId: drop.id,
        oldData: drop as unknown as Prisma.InputJsonValue,
        metadata: {
          winnerId: keep.id,
          winnerName: keep.name,
          joins: Object.fromEntries(
            live.map((t) => [t.table, { movedItemIds: t.moved, dedupedItemIds: t.deduped }]),
          ),
          movedCargoIds: cargoMoves.map((c) => c.id),
          mergedCargos: cargoMerges.map((m) => ({
            from: m.from as unknown as Prisma.InputJsonValue,
            toId: m.to.id,
            userIds: cargoUserIds[m.from.id],
            employeeIds: cargoEmployeeIds[m.from.id],
          })),
          machineIds: machines.map((m) => m.id),
          script: 'merge-duplicate-production-areas',
        },
      },
    });

    await tx.productionArea.delete({ where: { id: drop.id } });
  });

  console.log(`  ✓ Fusionada. «${dropName}» borrada.`);
  return true;
}

async function main() {
  console.log(`→ [${ENV}] ${APPLY ? 'APLICANDO' : 'SIMULACIÓN (usa --apply para escribir)'}`);

  const pairs = MERGE_ARGS.map(parsePair);
  if (DETECT) pairs.push(...(await detectPairs()));
  if (!pairs.length) {
    console.error('❌ Indica al menos un --merge="<se queda>|<se borra>" o usa --duplicates.');
    process.exit(1);
  }

  // Un área no puede quedarse en un par y borrarse en otro: el orden importaría.
  const drops = new Set(pairs.map(([, d]) => d));
  const clash = pairs.find(([k]) => drops.has(k));
  if (clash) {
    console.error(`❌ «${clash[0]}» aparece como la que se queda y como la que se borra.`);
    process.exit(1);
  }

  let ok = true;
  for (const [keepName, dropName] of pairs) {
    ok = (await mergePair(keepName, dropName)) && ok;
  }
  if (!ok) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
