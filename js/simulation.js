import { TILE_TYPES, WORLD_CONFIG, isWalkable, depleteGrass, updateGrassRegrowth, getRandomGrassSpawn, getRandomWalkableTile, isTileFreeOfEntities, getWorldTraitDetails, getWorldRules } from './world.js';
import { createRabbit, createWolf, RABBIT_CONFIG, WOLF_CONFIG, getEntityRenderPos, setIdCounters, sanitizeEntityPosition } from './entities.js';

const MAX_EVENTS = 120;
const MAX_HISTORY = 240;
const HISTORY_INTERVAL = 1.0;
const SEASON_LENGTH = 90;
const SEASONS = [
  { id: 'spring', name: 'Spring', regrowMult: 1.25, hungerMult: 0.95 },
  { id: 'summer', name: 'Summer', regrowMult: 1, hungerMult: 1 },
  { id: 'autumn', name: 'Autumn', regrowMult: 0.8, hungerMult: 1.1 },
  { id: 'winter', name: 'Winter', regrowMult: 0.55, hungerMult: 1.2 }
];
export const RAIN_CONFIG = { duration: 12, brushSize: 3, shape: 'round' };
export const BLOOM_CONFIG = { duration: 18, brushSize: 3, shape: 'round' };
export const SANCTUARY_CONFIG = { duration: 24, brushSize: 3, shape: 'round' };
export const WILDFIRE_CONFIG = { duration: 8, brushSize: 3, shape: 'round', damagePerSec: 22, spreadDelay: 0.35 };
export const RECOVERY_CONFIG = { brushSize: 3, shape: 'round', regrowBoost: 1.5 };

export function getSeasonForTime(time) {
  const idx = Math.floor(Math.max(0, time) / SEASON_LENGTH) % SEASONS.length;
  return { ...SEASONS[idx], index: idx, length: SEASON_LENGTH };
}

export function createSimulation(world, options = {}) {
  const rabbits = options.initialRabbits ?? spawnInitialRabbits(world);
  const wolves = options.initialWolves ?? spawnInitialWolves(world, rabbits);
  const sim = {
    world,
    rabbits,
    wolves,
    rains: Array.isArray(options.rains) ? options.rains : [],
    blooms: Array.isArray(options.blooms) ? options.blooms : [],
    sanctuaries: Array.isArray(options.sanctuaries) ? options.sanctuaries : [],
    wildfires: Array.isArray(options.wildfires) ? options.wildfires : [],
    stats: {
      rabbitBirths: 0, rabbitDeaths: 0,
      wolfBirths: 0, wolfDeaths: 0,
      successfulHunts: 0
    },
    time: 0,
    season: getSeasonForTime(0),
    events: [],
    history: [],
    _historyTimer: 0,
    _eventSeq: 1,
    _regrowBatch: 0,
    _regrowFlush: 0,
    _rainSeq: 1,
    _bloomSeq: 1,
    _sanctuarySeq: 1,
    _wildfireSeq: 1
  };
  if (!options.skipWelcome) addEvent(sim, 'world', buildWorldIntro(sim));
  recordHistory(sim, true);
  return sim;
}

export function resetSimulation(sim) {
  sim.rabbits.length = 0;
  sim.wolves.length = 0;
  sim.rains.length = 0;
  sim.blooms.length = 0;
  sim.sanctuaries.length = 0;
  sim.wildfires.length = 0;
  sim.stats.rabbitBirths = 0; sim.stats.rabbitDeaths = 0;
  sim.stats.wolfBirths = 0; sim.stats.wolfDeaths = 0;
  sim.stats.successfulHunts = 0;
  sim.time = 0;
  sim.season = getSeasonForTime(0);
  sim.events.length = 0; sim._eventSeq = 1;
  sim.history.length = 0; sim._historyTimer = 0;
  sim._regrowBatch = 0; sim._regrowFlush = 0;
  sim._rainSeq = 1;
  sim._bloomSeq = 1;
  sim._sanctuarySeq = 1;
  sim._wildfireSeq = 1;
  const rabbits = spawnInitialRabbits(sim.world);
  const wolves = spawnInitialWolves(sim.world, rabbits);
  sim.rabbits.push(...rabbits);
  sim.wolves.push(...wolves);
  addEvent(sim, 'world', 'Simulation reset. ' + getWorldTraitSummary(sim.world));
  for (const r of rabbits) addEvent(sim, 'birth', `Rabbit #${r.id} entered the world.`);
  for (const w of wolves) addEvent(sim, 'birth', `Wolf #${w.id} entered the world.`);
  recordHistory(sim, true);
}

function spawnInitialRabbits(world) {
  const delta = Math.round(Number(world?.traitEffects?.rabbitSpawnDelta || 0));
  const count = clamp(randInt(RABBIT_CONFIG.countMin, RABBIT_CONFIG.countMax) + delta, 1, 40);
  const hungerMult = Number(world?.traitEffects?.rabbitHungerMult || 1);
  const rabbits = [];
  const used = new Set();
  let attempts = 0;
  while (rabbits.length < count && attempts < 700) {
    attempts++;
    const pos = getRandomGrassSpawn(world) || getRandomWalkableTile(world);
    if (!pos) break;
    const key = `${pos.x},${pos.y}`;
    if (used.has(key)) continue;
    used.add(key);
    const r = createRabbit(pos.x, pos.y);
    r.hungerRate = clamp(r.hungerRate * hungerMult, 0.5, 12);
    rabbits.push(r);
  }
  return rabbits;
}

function spawnInitialWolves(world, rabbits) {
  const delta = Math.round(Number(world?.traitEffects?.wolfSpawnDelta || 0));
  const count = clamp(randInt(WOLF_CONFIG.countMin, WOLF_CONFIG.countMax) + delta, 0, 20);
  const visionDelta = Number(world?.traitEffects?.wolfVisionDelta || 0);
  const wolves = [];
  const used = new Set(rabbits.map((r) => `${r.tileX},${r.tileY}`));
  let attempts = 0;
  while (wolves.length < count && attempts < 900) {
    attempts++;
    const pos = getRandomWalkableTile(world) || getRandomGrassSpawn(world);
    if (!pos) break;
    const key = `${pos.x},${pos.y}`;
    if (used.has(key)) continue;
    let tooClose = false;
    for (const r of rabbits) if (manhattan(pos.x, pos.y, r.tileX, r.tileY) < 3) { tooClose = true; break; }
    if (tooClose && attempts < 500) continue;
    used.add(key);
    const w = createWolf(pos.x, pos.y);
    w.visionRange = clamp(w.visionRange + visionDelta, 3, 12);
    wolves.push(w);
  }
  return wolves;
}

export function stepSimulation(sim, dt) {
  const prevSeason = sim.season?.id;
  sim.time += dt;
  sim.season = getSeasonForTime(sim.time);
  if (prevSeason && sim.season.id !== prevSeason) addEvent(sim, 'world', `Season changed to ${sim.season.name}.`);
  updateRains(sim, dt);
  updateBlooms(sim, dt);
  updateSanctuaries(sim, dt);
  updateWildfires(sim, dt);

  sim._regrowBatch = 0;
  updateGrassRegrowth(sim.world, dt, () => { sim._regrowBatch++; }, sim.rains, sim.season.regrowMult);
  if (sim._regrowBatch > 0) {
    sim._regrowFlush += sim._regrowBatch;
  }
  // aggregate regrow events to avoid log spam
  if (sim._regrowFlush >= 6 || (sim._regrowFlush > 0 && sim.time % 5 < dt)) {
    addEvent(sim, 'grass', `${sim._regrowFlush} grass tile${sim._regrowFlush === 1 ? '' : 's'} regrew.`);
    sim._regrowFlush = 0;
  }

  // update in type order but interactions resolved via shared arrays
  for (const rabbit of sim.rabbits) if (rabbit.alive) updateRabbit(rabbit, sim, dt);
  for (const wolf of sim.wolves) if (wolf.alive) updateWolf(wolf, sim, dt);

  handleRabbitReproduction(sim);
  handleWolfReproduction(sim);

  let rabbitDeaths = 0;
  for (let i = sim.rabbits.length - 1; i >= 0; i--) {
    if (!sim.rabbits[i].alive) {
      const r = sim.rabbits[i];
      if (r._deathLogged) { /* already counted in hunt */ }
      else { addEvent(sim, 'death', `Rabbit #${r.id} died.`); }
      sim.rabbits.splice(i, 1);
      rabbitDeaths++;
    }
  }
  if (rabbitDeaths) sim.stats.rabbitDeaths += rabbitDeaths;

  let wolfDeaths = 0;
  for (let i = sim.wolves.length - 1; i >= 0; i--) {
    if (!sim.wolves[i].alive) {
      const w = sim.wolves[i];
      if (!w._deathLogged) addEvent(sim, 'death', `Wolf #${w.id} died.`);
      sim.wolves.splice(i, 1);
      wolfDeaths++;
    }
  }
  if (wolfDeaths) sim.stats.wolfDeaths += wolfDeaths;

  sim._historyTimer += dt;
  if (sim._historyTimer >= HISTORY_INTERVAL) {
    sim._historyTimer = 0;
    recordHistory(sim);
  }
  return sim;
}

function updateRabbit(rabbit, sim, dt) {
  const { world } = sim;
  if (!rabbit.alive) return;
  rabbit.age += dt;
  rabbit.reproductionCooldown = Math.max(0, rabbit.reproductionCooldown - dt);
  decayMemory(rabbit, dt);
  const rabbitHabitat = getHabitatScore('rabbit', world, rabbit.tileX, rabbit.tileY);
  const seasonHunger = sim.season?.hungerMult ?? 1;
  rabbit.hunger = clamp(rabbit.hunger + rabbit.hungerRate * dt * seasonHunger * (rabbitHabitat < 0 ? 1.2 : rabbitHabitat > 1.4 ? 0.92 : 1), 0, RABBIT_CONFIG.maxHunger);
  if (rabbit.hunger > RABBIT_CONFIG.hungerThreshold) {
    rabbit.energy -= RABBIT_CONFIG.energyDrainWhenHungry * dt * (rabbit.hunger / RABBIT_CONFIG.maxHunger) * (rabbitHabitat < 0 ? 1.1 : 1);
  } else {
    rabbit.energy -= RABBIT_CONFIG.idleEnergyDrain * dt * (rabbitHabitat < 0 ? 1.15 : 1);
  }
  rabbit.energy = clamp(rabbit.energy, 0, RABBIT_CONFIG.maxEnergy);

  if (rabbit.age >= rabbit.maxAge || rabbit.energy <= 0) {
    killEntity(rabbit);
    return;
  }

  // if terrain under moving/stopped rabbit became invalid, stop safely
  if (!isWalkable(world, rabbit.tileX, rabbit.tileY) && !isMoving(rabbit)) {
    const safe = getRandomWalkableTile(world, { rabbits: sim.rabbits, wolves: sim.wolves }) || { x: rabbit.tileX, y: rabbit.tileY };
    placeEntityAt(rabbit, safe.x, safe.y);
  }

  if (rabbit.state === 'eating') {
    rabbit.eatTimer -= dt;
    if (rabbit.eatTimer <= 0) finishEating(rabbit, sim);
    return;
  }

  if (isMoving(rabbit)) {
    advanceMovement(rabbit, world, dt, speedForRabbit(rabbit));
    rabbit.energy -= (isRabbitFleeing(rabbit) ? RABBIT_CONFIG.fleeExtraDrain : 0) * dt;
    rabbit.energy = clamp(rabbit.energy, 0, RABBIT_CONFIG.maxEnergy);
    if (rabbit.energy <= 0) { snapToTile(rabbit); killEntity(rabbit); }
    return;
  }

  snapToTile(rabbit);
  if (!isWalkable(world, rabbit.tileX, rabbit.tileY)) {
    const safe = getRandomWalkableTile(world, { rabbits: sim.rabbits, wolves: sim.wolves });
    if (safe) placeEntityAt(rabbit, safe.x, safe.y);
  }

  const threat = findNearestWolf(sim.wolves, rabbit.tileX, rabbit.tileY, RABBIT_CONFIG.wolfDetectRadius);
  if (threat) {
    rabbit.state = 'fleeing';
    rememberLocation(rabbit, 'danger', threat.tileX, threat.tileY, 14);
    alertNearbyRabbits(sim.rabbits, rabbit, threat);
    const step = chooseStepAway(rabbit, world, sim.rabbits, sim.wolves, threat.tileX, threat.tileY)
      || anyValidStep(rabbit, world, sim.rabbits, sim.wolves);
    if (step) beginMove(rabbit, step.x, step.y);
    else { rabbit.wanderPause = 0.2; }
    return;
  }

  const rememberedDanger = getMemory(rabbit, 'danger');
  if (rememberedDanger && manhattan(rabbit.tileX, rabbit.tileY, rememberedDanger.x, rememberedDanger.y) <= 4) {
    rabbit.state = 'fleeing';
    const step = chooseStepAway(rabbit, world, sim.rabbits, sim.wolves, rememberedDanger.x, rememberedDanger.y)
      || anyValidStep(rabbit, world, sim.rabbits, sim.wolves);
    if (step) beginMove(rabbit, step.x, step.y); else wander(rabbit, world, sim.rabbits, sim.wolves, dt);
    return;
  }

  const hungry = rabbit.hunger >= RABBIT_CONFIG.hungerThreshold || rabbit.energy < 55;
  if (hungry) {
    const food = findNearestFood(world, sim.blooms, rabbit.tileX, rabbit.tileY, RABBIT_CONFIG.foodSearchRadius);
    const rememberedFood = !food ? getMemory(rabbit, 'food') : null;
    const rememberedFoodValid = rememberedFood && (isTileInBloom(rememberedFood.x, rememberedFood.y, sim.blooms) || world.tiles[rememberedFood.y]?.[rememberedFood.x] === TILE_TYPES.GRASS);
    if (rememberedFood && !rememberedFoodValid) clearMemoryIfMatches(rabbit, 'food', rememberedFood.x, rememberedFood.y);
    const targetFood = food || (rememberedFoodValid ? rememberedFood : null);
    if (targetFood) {
      if (targetFood.x === rabbit.tileX && targetFood.y === rabbit.tileY) {
        if (isTileInBloom(targetFood.x, targetFood.y, sim.blooms) || world.tiles[targetFood.y]?.[targetFood.x] === TILE_TYPES.GRASS) { startRabbitEating(rabbit); return; }
        clearMemoryIfMatches(rabbit, 'food', targetFood.x, targetFood.y);
      } else {
        rabbit.state = 'searching';
        const step = chooseStepToward(rabbit, world, sim.rabbits, sim.wolves, targetFood.x, targetFood.y);
        if (step) beginMove(rabbit, step.x, step.y); else wander(rabbit, world, sim.rabbits, sim.wolves, dt);
        return;
      }
    }
    const migrateTarget = getRabbitMigrationTarget(rabbit, sim);
    if (migrateTarget) {
      rabbit.state = 'migrating';
      const step = chooseStepToward(rabbit, world, sim.rabbits, sim.wolves, migrateTarget.x, migrateTarget.y);
      if (step) beginMove(rabbit, step.x, step.y); else wander(rabbit, world, sim.rabbits, sim.wolves, dt);
      return;
    }
  } else if (rabbit.memory?.kind === 'migrate' && getLocalFoodScore(sim.world, sim.blooms, rabbit.tileX, rabbit.tileY) >= 3) {
    clearMemoryIfMatches(rabbit, 'migrate', rabbit.memory.x, rabbit.memory.y);
  }

  rabbit.state = 'wandering';
  wander(rabbit, world, sim.rabbits, sim.wolves, dt);
}

function updateWolf(wolf, sim, dt) {
  const { world, rabbits } = sim;
  if (!wolf.alive) return;
  wolf.age += dt;
  wolf.reproductionCooldown = Math.max(0, wolf.reproductionCooldown - dt);
  wolf.huntEffectTimer = Math.max(0, wolf.huntEffectTimer - dt);
  decayMemory(wolf, dt);
  const wolfHabitat = getHabitatScore('wolf', world, wolf.tileX, wolf.tileY);
  const seasonHunger = sim.season?.hungerMult ?? 1;
  wolf.hunger = clamp(wolf.hunger + wolf.hungerRate * dt * seasonHunger * (wolfHabitat < 0.2 ? 1.12 : wolfHabitat > 1.2 ? 0.95 : 1), 0, WOLF_CONFIG.maxHunger);
  if (wolf.hunger > WOLF_CONFIG.hungerThreshold) {
    wolf.energy -= WOLF_CONFIG.energyDrainWhenHungry * dt * (wolf.hunger / WOLF_CONFIG.maxHunger) * (wolfHabitat < 0.2 ? 1.08 : 1);
  } else {
    wolf.energy -= WOLF_CONFIG.idleEnergyDrain * dt * (wolfHabitat < 0.2 ? 1.1 : 1);
  }
  wolf.energy = clamp(wolf.energy, 0, WOLF_CONFIG.maxEnergy);

  if (wolf.age >= wolf.maxAge || wolf.energy <= 0) {
    killEntity(wolf);
    return;
  }

  if (!isWalkable(world, wolf.tileX, wolf.tileY) && !isMoving(wolf)) {
    const safe = getRandomWalkableTile(world, { rabbits: sim.rabbits, wolves: sim.wolves });
    if (safe) placeEntityAt(wolf, safe.x, safe.y);
  }

  if (wolf.state === 'eating') {
    wolf.eatTimer -= dt;
    if (wolf.eatTimer <= 0) {
      wolf.state = 'resting';
      wolf.restTimer = rand(WOLF_CONFIG.restDurationMin, WOLF_CONFIG.restDurationMax);
    }
    return;
  }
  if (wolf.state === 'resting') {
    wolf.restTimer -= dt;
    if (wolf.restTimer <= 0) wolf.state = 'wandering';
    return;
  }

  if (isMoving(wolf)) {
    const chasing = wolf.state === 'chasing' || wolf.state === 'hunting';
    advanceMovement(wolf, world, dt, speedForWolf(wolf));
    wolf.energy -= (chasing ? WOLF_CONFIG.chaseExtraDrain : 0) * dt;
    wolf.energy = clamp(wolf.energy, 0, WOLF_CONFIG.maxEnergy);
    if (chasing) tryCatchTarget(wolf, sim);
    if (wolf.energy <= 0) { snapToTile(wolf); killEntity(wolf); }
    return;
  }

  snapToTile(wolf);
  if (wolf.state === 'chasing' || wolf.state === 'hunting') tryCatchTarget(wolf, sim);
  if (!wolf.alive || wolf.state === 'eating') return;

  const target = resolveWolfTarget(wolf, rabbits, sim.sanctuaries);
  if (target) {
    wolf.targetRabbitId = target.id;
    const posT = getEntityRenderPos(target);
    const posW = getEntityRenderPos(wolf);
    const d = euclid(posW.x, posW.y, posT.x, posT.y);
    if (d <= WOLF_CONFIG.catchDistance) { doCatch(wolf, target, sim); return; }
    wolf.state = d <= 1.35 ? 'hunting' : 'chasing';
    const step = chooseStepToward(wolf, world, sim.wolves, [], Math.round(posT.x), Math.round(posT.y));
    if (step) beginMove(wolf, step.x, step.y); else wander(wolf, world, sim.wolves, [], dt);
    return;
  }

  wolf.targetRabbitId = null;
  const rememberedFood = (wolf.hunger > WOLF_CONFIG.hungerThreshold * 0.8 || wolf.energy < 70) ? getMemory(wolf, 'food') : null;
  if (rememberedFood && (rememberedFood.x !== wolf.tileX || rememberedFood.y !== wolf.tileY)) {
    wolf.state = 'searching';
    const step = chooseStepToward(wolf, world, sim.wolves, [], rememberedFood.x, rememberedFood.y);
    if (step) { beginMove(wolf, step.x, step.y); return; }
  }
  wolf.state = (wolf.hunger > WOLF_CONFIG.hungerThreshold || wolf.energy < 60) ? 'searching' : 'wandering';
  wander(wolf, world, sim.wolves, [], dt);
}

function resolveWolfTarget(wolf, rabbits, sanctuaries) {
  let target = wolf.targetRabbitId != null ? rabbits.find((r) => r.id === wolf.targetRabbitId && r.alive) : null;
  if (target) {
    const d = euclid(wolf.tileX, wolf.tileY, target.tileX, target.tileY);
    if (d > WOLF_CONFIG.loseTargetRange || isTileInSanctuary(target.tileX, target.tileY, sanctuaries)) target = null;
  }
  if (!target) target = findNearestRabbit(rabbits, wolf.tileX, wolf.tileY, wolf.visionRange, sanctuaries);
  return target;
}

function tryCatchTarget(wolf, sim) {
  const target = sim.rabbits.find((r) => r.id === wolf.targetRabbitId && r.alive);
  if (!target) return;
  if (isTileInSanctuary(target.tileX, target.tileY, sim.sanctuaries) || isTileInSanctuary(wolf.tileX, wolf.tileY, sim.sanctuaries)) { wolf.targetRabbitId = null; if (wolf.state === 'chasing' || wolf.state === 'hunting') wolf.state = 'searching'; return; }
  const wp = getEntityRenderPos(wolf);
  const rp = getEntityRenderPos(target);
  if (euclid(wp.x, wp.y, rp.x, rp.y) <= WOLF_CONFIG.catchDistance) {
    doCatch(wolf, target, sim);
  }
}

function doCatch(wolf, rabbit, sim) {
  if (!rabbit.alive || wolf.state === 'eating') return;
  if (isTileInSanctuary(rabbit.tileX, rabbit.tileY, sim.sanctuaries) || isTileInSanctuary(wolf.tileX, wolf.tileY, sim.sanctuaries)) { wolf.targetRabbitId = null; if (wolf.state === 'chasing' || wolf.state === 'hunting') wolf.state = 'searching'; return; }
  killEntity(rabbit);
  rabbit._deathLogged = true;
  wolf.state = 'eating';
  wolf.eatTimer = WOLF_CONFIG.eatDuration;
  wolf.targetRabbitId = null;
  wolf.successfulHunts += 1;
  wolf.huntEffectTimer = 0.7;
  wolf.energy = clamp(wolf.energy + WOLF_CONFIG.energyRestoreEat, 0, WOLF_CONFIG.maxEnergy);
  wolf.hunger = clamp(wolf.hunger - WOLF_CONFIG.hungerReduceEat, 0, WOLF_CONFIG.maxHunger);
  rememberLocation(wolf, 'food', wolf.tileX, wolf.tileY, 26);
  sim.stats.successfulHunts += 1;
  snapToTile(wolf);
  addEvent(sim, 'hunt', `Wolf #${wolf.id} caught Rabbit #${rabbit.id}.`);
}

function startRabbitEating(rabbit) {
  rabbit.state = 'eating';
  rabbit.eatTimer = RABBIT_CONFIG.eatDuration;
}

function finishEating(rabbit, sim) {
  const inBloom = isTileInBloom(rabbit.tileX, rabbit.tileY, sim.blooms);
  let ate = false;
  if (inBloom) {
    ate = true;
  } else {
    ate = depleteGrass(sim.world, rabbit.tileX, rabbit.tileY);
  }
  if (ate) {
    rememberLocation(rabbit, 'food', rabbit.tileX, rabbit.tileY, 24);
    rabbit.energy = clamp(rabbit.energy + RABBIT_CONFIG.energyRestoreEat + (inBloom ? 10 : 0), 0, RABBIT_CONFIG.maxEnergy);
    rabbit.hunger = clamp(rabbit.hunger - RABBIT_CONFIG.hungerReduceEat - (inBloom ? 10 : 0), 0, RABBIT_CONFIG.maxHunger);
    if (Math.random() < 0.12) addEvent(sim, 'grass', inBloom ? `Rabbit #${rabbit.id} fed on blooming flowers.` : `Rabbit #${rabbit.id} grazed grass.`);
  } else {
    clearMemoryIfMatches(rabbit, 'food', rabbit.tileX, rabbit.tileY);
  }
  rabbit.state = 'wandering';
  rabbit.eatTimer = 0;
}

function wander(entity, world, sameSpecies, otherSpecies, dt) {
  entity.wanderPause -= dt;
  if (entity.wanderPause > 0) return;
  const migrate = getMemory(entity, 'migrate');
  const dirs = cardinalFrom(entity.tileX, entity.tileY)
    .filter(d => canEntityMoveTo(entity, world, sameSpecies, otherSpecies, d.x, d.y))
    .sort((a, b) => (getHabitatScore(entity.type, world, b.x, b.y) + getSocialScore(entity, sameSpecies, b.x, b.y) * 0.35 + (migrate ? (manhattan(entity.tileX, entity.tileY, migrate.x, migrate.y) - manhattan(b.x, b.y, migrate.x, migrate.y)) * 0.08 : 0)) - (getHabitatScore(entity.type, world, a.x, a.y) + getSocialScore(entity, sameSpecies, a.x, a.y) * 0.35 + (migrate ? (manhattan(entity.tileX, entity.tileY, migrate.x, migrate.y) - manhattan(a.x, a.y, migrate.x, migrate.y)) * 0.08 : 0)));
  if (dirs.length) {
    const pick = (dirs.length > 1 && Math.random() < 0.2) ? dirs[1] : dirs[0];
    beginMove(entity, pick.x, pick.y);
    entity.wanderPause = rand(0.2, 1.2);
    return;
  }
  entity.wanderPause = rand(0.4, 1.0);
}

function beginMove(entity, tx, ty) {
  entity.prevX = entity.tileX; entity.prevY = entity.tileY;
  entity.targetX = tx; entity.targetY = ty;
  entity.moveProgress = 0;
  entity.direction = directionFrom(entity.prevX, entity.prevY, tx, ty);
}

function advanceMovement(entity, world, dt, speed) {
  entity.energy -= (entity.type === 'wolf' ? WOLF_CONFIG.moveEnergyDrain : RABBIT_CONFIG.moveEnergyDrain) * dt;
  entity.moveProgress += dt * speed;
  if (entity.moveProgress >= 1) {
    entity.moveProgress = 1;
    snapToTileTarget(entity);
  } else {
    entity.x = entity.prevX + (entity.targetX - entity.prevX) * entity.moveProgress;
    entity.y = entity.prevY + (entity.targetY - entity.prevY) * entity.moveProgress;
  }
}

function snapToTile(entity) { entity.tileX = entity.targetX; entity.tileY = entity.targetY; entity.x = entity.targetX; entity.y = entity.targetY; }
function snapToTileTarget(entity) { snapToTile(entity); }
function isMoving(entity) { return entity.moveProgress < 1 || entity.tileX !== entity.targetX || entity.tileY !== entity.targetY; }

function canEntityMoveTo(entity, world, sameSpecies, otherSpecies, x, y) {
  if (!inBounds(world, x, y) || !isWalkable(world, x, y)) return false;
  for (const other of sameSpecies) {
    if (other === entity || !other.alive) continue;
    // prevent target collisions and strong overlap on same species
    if (other.targetX === x && other.targetY === y) return false;
    if (other.tileX === x && other.tileY === y && other.moveProgress < 0.75) return false;
  }
  // avoid stepping into tiles currently occupied by the other species to reduce overlap
  for (const other of otherSpecies || []) {
    if (!other || !other.alive) continue;
    if (other.targetX === x && other.targetY === y) return false;
    if (other.tileX === x && other.tileY === y && other.moveProgress < 0.5) return false;
  }
  return true;
}

function getHabitatScore(entityType, world, x, y) {
  if (!inBounds(world, x, y)) return -99;
  const tile = world.tiles[y][x];
  if (entityType === 'rabbit') {
    let score = tile === TILE_TYPES.GRASS ? 1.2 : tile === TILE_TYPES.BUSH ? 1.6 : tile === TILE_TYPES.DIRT ? -0.4 : -2;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx, ny = y + dy;
      if (!inBounds(world, nx, ny)) { score -= 0.05; continue; }
      const n = world.tiles[ny][nx];
      if (n === TILE_TYPES.BUSH || n === TILE_TYPES.TREE || n === TILE_TYPES.ROCK) score += 0.12;
      if (n === TILE_TYPES.WATER) score -= 0.08;
      if (n === TILE_TYPES.GRASS) score += 0.03;
    }
    return score;
  }
  let score = tile === TILE_TYPES.GRASS ? 1.1 : tile === TILE_TYPES.DIRT ? 0.9 : tile === TILE_TYPES.BUSH ? 0.5 : -2;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (dx === 0 && dy === 0) continue;
    const nx = x + dx, ny = y + dy;
    if (!inBounds(world, nx, ny)) { score -= 0.05; continue; }
    const n = world.tiles[ny][nx];
    if (n === TILE_TYPES.GRASS || n === TILE_TYPES.DIRT) score += 0.05;
    if (n === TILE_TYPES.WATER || n === TILE_TYPES.ROCK) score -= 0.08;
    if (n === TILE_TYPES.TREE) score -= 0.03;
  }
  return score;
}

export function getHabitatPreferenceLabel(entityType) {
  return entityType === 'rabbit'
    ? 'Prefers grassy cover near bushes/trees; avoids exposed dirt.'
    : 'Prefers open grass/dirt for hunting; avoids water and tight obstacles.';
}

function rememberLocation(entity, kind, x, y, ttl) {
  entity.memory = { kind, x, y, ttl };
}

function getMemory(entity, kind) {
  const m = entity?.memory;
  if (!m || m.kind !== kind || (Number(m.ttl) || 0) <= 0) return null;
  return m;
}

function decayMemory(entity, dt) {
  if (!entity?.memory) return;
  entity.memory.ttl = Math.max(0, (Number(entity.memory.ttl) || 0) - dt);
  if (entity.memory.ttl <= 0) entity.memory = null;
}

function clearMemoryIfMatches(entity, kind, x, y) {
  const m = entity?.memory;
  if (m && m.kind === kind && m.x === x && m.y === y) entity.memory = null;
}

function alertNearbyRabbits(rabbits, source, threat, radius = 4) {
  for (const r of rabbits) {
    if (!r.alive || r === source) continue;
    if (euclid(r.tileX, r.tileY, source.tileX, source.tileY) > radius) continue;
    rememberLocation(r, 'danger', threat.tileX, threat.tileY, 10);
  }
}

function getSocialScore(entity, sameSpecies, x, y) {
  if (entity.type !== 'rabbit') return 0;
  let nearby = 0;
  for (const other of sameSpecies) {
    if (!other.alive || other === entity) continue;
    if (manhattan(x, y, other.tileX, other.tileY) <= 3) nearby++;
  }
  if (nearby === 0) return -0.1;
  if (nearby <= 3) return 0.08 * nearby;
  return 0.15;
}

function scoreMovementOption(entity, world, option, goalX, goalY, mode, sameSpecies = null) {
  const goalDist = manhattan(option.x, option.y, goalX, goalY);
  const habitat = getHabitatScore(entity.type, world, option.x, option.y);
  const social = sameSpecies ? getSocialScore(entity, sameSpecies, option.x, option.y) : 0;
  const goalWeight = mode === 'away' ? -1.15 : 1.1;
  const habitatWeight = entity.type === 'rabbit' ? 0.55 : 0.45;
  return goalDist * goalWeight - habitat * habitatWeight - social * 0.5 + (hash(option.x + entity.id * 13, option.y + Math.floor((entity.age || 0) * 10)) % 7) * 0.01;
}

function chooseStepToward(entity, world, sameSpecies, otherSpecies, goalX, goalY) {
  const options = cardinalFrom(entity.tileX, entity.tileY).filter((o) => canEntityMoveTo(entity, world, sameSpecies, otherSpecies, o.x, o.y));
  if (options.length === 0) return null;
  options.sort((a, b) => scoreMovementOption(entity, world, a, goalX, goalY, 'toward', sameSpecies) - scoreMovementOption(entity, world, b, goalX, goalY, 'toward', sameSpecies));
  if (options.length > 1 && Math.random() < 0.08) return options[1];
  return options[0];
}

function chooseStepAway(entity, world, sameSpecies, otherSpecies, threatX, threatY) {
  const options = cardinalFrom(entity.tileX, entity.tileY).filter((o) => canEntityMoveTo(entity, world, sameSpecies, otherSpecies, o.x, o.y));
  if (options.length === 0) return null;
  const cur = manhattan(entity.tileX, entity.tileY, threatX, threatY);
  options.sort((a, b) => scoreMovementOption(entity, world, a, threatX, threatY, 'away', sameSpecies) - scoreMovementOption(entity, world, b, threatX, threatY, 'away', sameSpecies));
  const improving = options.filter((o) => manhattan(o.x, o.y, threatX, threatY) >= cur);
  const pool = improving.length ? improving : options;
  if (pool.length > 1 && Math.random() < 0.08) return pool[1];
  return pool[0];
}

function anyValidStep(entity, world, sameSpecies, otherSpecies) {
  const options = cardinalFrom(entity.tileX, entity.tileY).filter((o) => canEntityMoveTo(entity, world, sameSpecies, otherSpecies, o.x, o.y));
  if (options.length === 0) return null;
  options.sort((a, b) => (getHabitatScore(entity.type, world, b.x, b.y) + getSocialScore(entity, sameSpecies, b.x, b.y) * 0.3) - (getHabitatScore(entity.type, world, a.x, a.y) + getSocialScore(entity, sameSpecies, a.x, a.y) * 0.3));
  return options[0];
}

function isTileInBloom(x, y, blooms) {
  if (!Array.isArray(blooms) || blooms.length === 0) return false;
  for (const bloom of blooms) {
    if ((Number(bloom?.remaining) || 0) <= 0) continue;
    const radius = Math.max(0, Math.round(Number(bloom.radius) || 0));
    const dx = x - (Number(bloom.x) || 0);
    const dy = y - (Number(bloom.y) || 0);
    if (bloom.shape === 'round') { if (dx * dx + dy * dy > radius * radius) continue; }
    else if (Math.abs(dx) > radius || Math.abs(dy) > radius) continue;
    return true;
  }
  return false;
}

function isTileInSanctuary(x, y, sanctuaries) {
  if (!Array.isArray(sanctuaries) || sanctuaries.length === 0) return false;
  for (const sanctuary of sanctuaries) {
    if ((Number(sanctuary?.remaining) || 0) <= 0) continue;
    const radius = Math.max(0, Math.round(Number(sanctuary.radius) || 0));
    const dx = x - (Number(sanctuary.x) || 0);
    const dy = y - (Number(sanctuary.y) || 0);
    if (sanctuary.shape === 'round') { if (dx * dx + dy * dy > radius * radius) continue; }
    else if (Math.abs(dx) > radius || Math.abs(dy) > radius) continue;
    return true;
  }
  return false;
}

function findNearestFood(world, blooms, x, y, radius) {
  let best = null, bestDist = Infinity;
  const minX = Math.max(0, x - radius), maxX = Math.min(world.width - 1, x + radius);
  const minY = Math.max(0, y - radius), maxY = Math.min(world.height - 1, y + radius);
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      if (!isTileInBloom(tx, ty, blooms)) continue;
      if (!isWalkable(world, tx, ty)) continue;
      const d = manhattan(x, y, tx, ty);
      if (d < bestDist) { bestDist = d; best = { x: tx, y: ty }; }
    }
  }
  if (best) return best;
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      if (world.tiles[ty][tx] !== TILE_TYPES.GRASS) continue;
      const d = manhattan(x, y, tx, ty);
      if (d < bestDist) { bestDist = d; best = { x: tx, y: ty }; }
    }
  }
  return best;
}

function getLocalFoodScore(world, blooms, x, y, radius = 4) {
  let score = 0;
  const minX = Math.max(0, x - radius), maxX = Math.min(world.width - 1, x + radius);
  const minY = Math.max(0, y - radius), maxY = Math.min(world.height - 1, y + radius);
  for (let ty = minY; ty <= maxY; ty++) for (let tx = minX; tx <= maxX; tx++) {
    if (isTileInBloom(tx, ty, blooms)) { score += 2; continue; }
    if (world.tiles[ty][tx] === TILE_TYPES.GRASS) score += 1;
  }
  return score;
}

function findBetterFoodArea(world, blooms, x, y, minDist = 5) {
  let best = null, bestScore = -Infinity;
  for (let ty = 0; ty < world.height; ty++) for (let tx = 0; tx < world.width; tx++) {
    if (!isWalkable(world, tx, ty)) continue;
    if (!isTileInBloom(tx, ty, blooms) && world.tiles[ty][tx] !== TILE_TYPES.GRASS) continue;
    const d = manhattan(x, y, tx, ty);
    if (d < minDist) continue;
    const local = getLocalFoodScore(world, blooms, tx, ty, 2);
    const score = local * 4 - d * 0.08;
    if (score > bestScore) { bestScore = score; best = { x: tx, y: ty, score: local }; }
  }
  return best;
}

function getRabbitMigrationTarget(rabbit, sim) {
  const localScore = getLocalFoodScore(sim.world, sim.blooms, rabbit.tileX, rabbit.tileY, 4);
  const memory = getMemory(rabbit, 'migrate');
  if (memory) {
    if (localScore >= 4 || manhattan(rabbit.tileX, rabbit.tileY, memory.x, memory.y) <= 1) {
      clearMemoryIfMatches(rabbit, 'migrate', memory.x, memory.y);
    } else {
      return memory;
    }
  }
  if (rabbit.hunger < RABBIT_CONFIG.hungerThreshold && rabbit.energy > 45) return null;
  if (localScore > 2) return null;
  const target = findBetterFoodArea(sim.world, sim.blooms, rabbit.tileX, rabbit.tileY);
  if (!target) return null;
  rememberLocation(rabbit, 'migrate', target.x, target.y, 30);
  if (!sim._lastMigrationEvent || sim.time - sim._lastMigrationEvent > 12) {
    sim._lastMigrationEvent = sim.time;
    addEvent(sim, 'info', `Rabbits near ${rabbit.tileX},${rabbit.tileY} are migrating toward better forage.`);
  }
  return getMemory(rabbit, 'migrate');
}

function findNearestWolf(wolves, x, y, radius) {
  let best = null, bestD = Infinity;
  for (const w of wolves) {
    if (!w.alive) continue;
    const d = euclid(x, y, w.tileX, w.tileY);
    if (d <= radius && d < bestD) { bestD = d; best = w; }
  }
  return best;
}

function findNearestRabbit(rabbits, x, y, radius, sanctuaries = null) {
  let best = null, bestD = Infinity;
  for (const r of rabbits) {
    if (!r.alive) continue;
    if (isTileInSanctuary(r.tileX, r.tileY, sanctuaries)) continue;
    const d = euclid(x, y, r.tileX, r.tileY);
    if (d <= radius && d < bestD) { bestD = d; best = r; }
  }
  return best;
}

function handleRabbitReproduction(sim) {
  const { world, rabbits, wolves, stats } = sim;
  const candidates = rabbits.filter((r) => canRabbitReproduce(r));
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (!a.alive || !canRabbitReproduce(a)) continue;
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (!b.alive || !canRabbitReproduce(b)) continue;
      if (entityDistance(a, b) <= RABBIT_CONFIG.reproduceDistance) {
        const babyPos = findBirthSpot(world, rabbits, wolves, a, b);
        if (babyPos) {
          const baby = createRabbit(babyPos.x, babyPos.y, { age: 0, energy: 75, hunger: 15, reproductionCooldown: 10 });
          baby.hungerRate = clamp(baby.hungerRate * Number(sim.world?.traitEffects?.rabbitHungerMult || 1), 0.5, 12);
          rabbits.push(baby);
          stats.rabbitBirths += 1;
          applyReproCost(a, RABBIT_CONFIG); applyReproCost(b, RABBIT_CONFIG);
          a.state = 'wandering'; b.state = 'wandering';
          addEvent(sim, 'birth', `Rabbit #${baby.id} was born.`);
          break;
        }
      }
    }
  }
}

function handleWolfReproduction(sim) {
  const { world, rabbits, wolves, stats } = sim;
  const candidates = wolves.filter((w) => canWolfReproduce(w));
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (!a.alive || !canWolfReproduce(a)) continue;
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (!b.alive || !canWolfReproduce(b)) continue;
      if (entityDistance(a, b) <= WOLF_CONFIG.reproduceDistance) {
        const babyPos = findBirthSpot(world, wolves, rabbits, a, b);
        if (babyPos) {
          const baby = createWolf(babyPos.x, babyPos.y, { age: 0, energy: 78, hunger: 20, reproductionCooldown: 16 });
          baby.visionRange = clamp(baby.visionRange + Number(sim.world?.traitEffects?.wolfVisionDelta || 0), 3, 12);
          wolves.push(baby);
          stats.wolfBirths += 1;
          applyReproCost(a, WOLF_CONFIG); applyReproCost(b, WOLF_CONFIG);
          a.state = 'wandering'; b.state = 'wandering';
          addEvent(sim, 'birth', `Wolf #${baby.id} was born.`);
          break;
        }
      }
    }
  }
}

function canRabbitReproduce(r) {
  return r.alive && r.age >= RABBIT_CONFIG.reproduceMinAge && r.energy >= RABBIT_CONFIG.reproduceMinEnergy && r.hunger <= RABBIT_CONFIG.reproduceMaxHunger && r.reproductionCooldown <= 0 && r.state !== 'eating' && r.state !== 'fleeing' && r.state !== 'migrating';
}
function canWolfReproduce(w) {
  return w.alive && w.age >= WOLF_CONFIG.reproduceMinAge && w.energy >= WOLF_CONFIG.reproduceMinEnergy && w.hunger <= WOLF_CONFIG.reproduceMaxHunger && w.reproductionCooldown <= 0 && (w.state === 'wandering' || w.state === 'searching' || w.state === 'resting');
}
function applyReproCost(e, cfg) { e.reproductionCooldown = cfg.reproduceCooldown; e.energy = Math.max(20, e.energy - cfg.reproduceCost); }

function findBirthSpot(world, primaryGroup, secondaryGroup, a, b) {
  const cx = Math.round((a.tileX + b.tileX) / 2);
  const cy = Math.round((a.tileY + b.tileY) / 2);
  for (let radius = 1; radius <= 3; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx, y = cy + dy;
        if (canEntityMoveTo({ tileX: -99, tileY: -99 }, world, primaryGroup, secondaryGroup, x, y)) return { x, y };
      }
    }
  }
  return null;
}

export function addRabbit(sim, x, y) {
  if (!isWalkable(sim.world, x, y) || !isTileFreeOfEntities(sim, x, y)) return null;
  const r = createRabbit(x, y, { age: rand(0, 6), energy: rand(75, 100), hunger: rand(5, 20) });
  const hungerMult = Number(sim.world?.traitEffects?.rabbitHungerMult || 1);
  r.hungerRate = clamp(r.hungerRate * hungerMult, 0.5, 12);
  sim.rabbits.push(r);
  sim.stats.rabbitBirths += 1; // tracked as introduction/birth total; event clarifies
  addEvent(sim, 'birth', `Rabbit #${r.id} was introduced.`);
  recordHistory(sim, true);
  return r;
}

export function addWolf(sim, x, y) {
  if (!isWalkable(sim.world, x, y) || !isTileFreeOfEntities(sim, x, y)) return null;
  const w = createWolf(x, y, { age: rand(0, 8), energy: rand(78, 100), hunger: rand(10, 25) });
  const visionDelta = Number(sim.world?.traitEffects?.wolfVisionDelta || 0);
  w.visionRange = clamp(w.visionRange + visionDelta, 3, 12);
  sim.wolves.push(w);
  sim.stats.wolfBirths += 1;
  addEvent(sim, 'birth', `Wolf #${w.id} was introduced.`);
  recordHistory(sim, true);
  return w;
}

export function addRain(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return null;
  const rain = {
    id: sim._rainSeq++,
    x: clampInt(x, 0, sim.world.width - 1),
    y: clampInt(y, 0, sim.world.height - 1),
    radius: Math.floor(RAIN_CONFIG.brushSize / 2),
    shape: RAIN_CONFIG.shape,
    duration: RAIN_CONFIG.duration,
    remaining: RAIN_CONFIG.duration
  };
  sim.rains.push(rain);
  addEvent(sim, 'world', `Rain fell over ${rain.x},${rain.y} for ${rain.duration}s, speeding grass regrowth.`);
  return rain;
}

export function addBloom(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return null;
  const bloom = {
    id: sim._bloomSeq++,
    x: clampInt(x, 0, sim.world.width - 1),
    y: clampInt(y, 0, sim.world.height - 1),
    radius: Math.floor(BLOOM_CONFIG.brushSize / 2),
    shape: BLOOM_CONFIG.shape,
    duration: BLOOM_CONFIG.duration,
    remaining: BLOOM_CONFIG.duration
  };
  sim.blooms.push(bloom);
  addEvent(sim, 'world', `Flowers bloomed over ${bloom.x},${bloom.y} for ${bloom.duration}s, attracting rabbits.`);
  return bloom;
}

export function addSanctuary(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return null;
  const sanctuary = {
    id: sim._sanctuarySeq++,
    x: clampInt(x, 0, sim.world.width - 1),
    y: clampInt(y, 0, sim.world.height - 1),
    radius: Math.floor(SANCTUARY_CONFIG.brushSize / 2),
    shape: SANCTUARY_CONFIG.shape,
    duration: SANCTUARY_CONFIG.duration,
    remaining: SANCTUARY_CONFIG.duration
  };
  sim.sanctuaries.push(sanctuary);
  addEvent(sim, 'world', `Sanctuary formed at ${sanctuary.x},${sanctuary.y} for ${sanctuary.duration}s; wolves avoid hunting there.`);
  return sanctuary;
}

function updateRains(sim, dt) {
  if (!Array.isArray(sim.rains) || sim.rains.length === 0) return;
  for (let i = sim.rains.length - 1; i >= 0; i--) {
    const rain = sim.rains[i];
    rain.remaining = Math.max(0, (Number(rain.remaining) || 0) - dt);
    if (rain.remaining <= 0) {
      sim.rains.splice(i, 1);
      addEvent(sim, 'world', `Rain cloud at (${rain.x}, ${rain.y}) cleared.`);
    }
  }
}

function updateBlooms(sim, dt) {
  if (!Array.isArray(sim.blooms) || sim.blooms.length === 0) return;
  for (let i = sim.blooms.length - 1; i >= 0; i--) {
    const bloom = sim.blooms[i];
    bloom.remaining = Math.max(0, (Number(bloom.remaining) || 0) - dt);
    if (bloom.remaining <= 0) {
      sim.blooms.splice(i, 1);
      addEvent(sim, 'world', `Bloom patch at (${bloom.x}, ${bloom.y}) faded.`);
    }
  }
}

function updateSanctuaries(sim, dt) {
  if (!Array.isArray(sim.sanctuaries) || sim.sanctuaries.length === 0) return;
  for (let i = sim.sanctuaries.length - 1; i >= 0; i--) {
    const sanctuary = sim.sanctuaries[i];
    sanctuary.remaining = Math.max(0, (Number(sanctuary.remaining) || 0) - dt);
    if (sanctuary.remaining <= 0) {
      sim.sanctuaries.splice(i, 1);
      addEvent(sim, 'world', `Sanctuary at (${sanctuary.x}, ${sanctuary.y}) faded.`);
    }
  }
}

export function addWildfire(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return null;
  const tx = clampInt(x, 0, sim.world.width - 1), ty = clampInt(y, 0, sim.world.height - 1);
  if (sim.world.tiles[ty]?.[tx] === TILE_TYPES.WATER) return null;
  const wildfire = {
    id: sim._wildfireSeq++,
    x: tx,
    y: ty,
    radius: Math.floor(WILDFIRE_CONFIG.brushSize / 2),
    shape: WILDFIRE_CONFIG.shape,
    duration: WILDFIRE_CONFIG.duration,
    remaining: WILDFIRE_CONFIG.duration,
    spreadTimer: 0,
    ignited: new Set([`${tx},${ty}`])
  };
  if (!igniteWildfireCell(sim, wildfire, wildfire.x, wildfire.y)) return null;
  sim.wildfires.push(wildfire);
  addEvent(sim, 'world', `Wildfire sparked at ${wildfire.x},${wildfire.y} for ${wildfire.duration}s; grass and creatures are at risk.`);
  return wildfire;
}

function powerAreaCells(world, x, y, radius, shape) {
  const cells = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (shape === 'round' && dx * dx + dy * dy > radius * radius) continue;
    const tx = x + dx, ty = y + dy;
    if (inBounds(world, tx, ty)) cells.push(`${tx},${ty}`);
  }
  return new Set(cells);
}

function effectOverlapsCells(effect, cellSet) {
  const radius = Math.max(0, Math.round(Number(effect.radius) || 0));
  const shape = effect.shape === 'round' ? 'round' : 'square';
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (shape === 'round' && dx * dx + dy * dy > radius * radius) continue;
    if (cellSet.has(`${effect.x + dx},${effect.y + dy}`)) return true;
  }
  return false;
}

export function cancelPowersAt(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return { cancelled: 0 };
  const cellSet = powerAreaCells(sim.world, x, y, Math.floor(RECOVERY_CONFIG.brushSize / 2), RECOVERY_CONFIG.shape);
  let cancelled = 0;
  const filter = (arr, name, at) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (effectOverlapsCells(arr[i], cellSet)) { const e = arr.splice(i, 1)[0]; cancelled++; addEvent(sim, 'world', `${name} at (${e.x}, ${e.y}) was calmed.`); }
    }
  };
  filter(sim.rains, 'Rain cloud', 'rains');
  filter(sim.blooms, 'Bloom patch', 'blooms');
  filter(sim.sanctuaries, 'Sanctuary', 'sanctuaries');
  filter(sim.wildfires, 'Wildfire', 'wildfires');
  return { cancelled };
}

export function recoverHabitatAt(sim, x, y) {
  if (!sim?.world || !inBounds(sim.world, x, y)) return { recovered: 0 };
  const radius = Math.floor(RECOVERY_CONFIG.brushSize / 2);
  const shape = RECOVERY_CONFIG.shape;
  let recovered = 0;
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (shape === 'round' && dx * dx + dy * dy > radius * radius) continue;
    const tx = x + dx, ty = y + dy;
    if (!inBounds(sim.world, tx, ty)) continue;
    if (sim.world.tiles[ty][tx] === TILE_TYPES.DIRT) {
      sim.world.tiles[ty][tx] = TILE_TYPES.GRASS;
      sim.world.regrowTimers[ty][tx] = 0;
      recovered++;
    }
  }
  for (let i = sim.wildfires.length - 1; i >= 0; i--) {
    const fire = sim.wildfires[i];
    const ignited = fire.ignited instanceof Set ? fire.ignited : new Set(Array.isArray(fire.ignited) ? fire.ignited : []);
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      if (shape === 'round' && dx * dx + dy * dy > radius * radius) continue;
      ignited.delete(`${x + dx},${y + dy}`);
    }
    fire.ignited = ignited;
    if (ignited.size === 0) { sim.wildfires.splice(i, 1); addEvent(sim, 'world', `Wildfire at (${fire.x}, ${fire.y}) was extinguished by recovery.`); }
  }
  if (recovered > 0) addEvent(sim, 'grass', `Recovery restored ${recovered} grass tile${recovered === 1 ? '' : 's'}.`);
  return { recovered };
}

function updateWildfires(sim, dt) {
  if (!Array.isArray(sim.wildfires) || sim.wildfires.length === 0) return;
  for (let i = sim.wildfires.length - 1; i >= 0; i--) {
    const fire = sim.wildfires[i];
    fire.remaining = Math.max(0, (Number(fire.remaining) || 0) - dt);
    fire.spreadTimer = (Number(fire.spreadTimer) || 0) + dt;
    while (fire.spreadTimer >= WILDFIRE_CONFIG.spreadDelay) {
      fire.spreadTimer -= WILDFIRE_CONFIG.spreadDelay;
      spreadWildfire(sim, fire);
    }
    applyWildfireDamage(sim, fire, dt);
    if (fire.remaining <= 0) {
      sim.wildfires.splice(i, 1);
      addEvent(sim, 'world', `Wildfire at (${fire.x}, ${fire.y}) burned out; the land can recover.`);
    }
  }
}

function spreadWildfire(sim, fire) {
  const radius = Math.max(0, Math.round(Number(fire.radius) || 0));
  const candidates = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (fire.shape === 'round' && dx * dx + dy * dy > radius * radius) continue;
    const x = fire.x + dx, y = fire.y + dy;
    if (!inBounds(sim.world, x, y)) continue;
    if (sim.world.tiles[y]?.[x] === TILE_TYPES.WATER) continue;
    const key = `${x},${y}`;
    if (fire.ignited.has(key)) continue;
    candidates.push({ x, y, key });
  }
  if (!candidates.length) return;
  const pick = candidates[randInt(0, candidates.length - 1)];
  fire.ignited.add(pick.key);
  igniteWildfireCell(sim, fire, pick.x, pick.y);
}

function igniteWildfireCell(sim, fire, x, y) {
  const tile = sim.world.tiles[y]?.[x];
  if (tile === TILE_TYPES.WATER) return false;
  if (tile === TILE_TYPES.GRASS || tile === TILE_TYPES.BUSH) {
    sim.world.tiles[y][x] = TILE_TYPES.DIRT;
    sim.world.regrowTimers[y][x] = Number(sim.world.grassRegrowTime ?? WORLD_CONFIG.grassRegrowTime);
  } else if (tile === TILE_TYPES.DIRT) {
    sim.world.regrowTimers[y][x] = Math.max(sim.world.regrowTimers[y][x] || 0, Number(sim.world.grassRegrowTime ?? WORLD_CONFIG.grassRegrowTime));
  }
  return true;
}

function isTileInWildfire(x, y, wildfires) {
  if (!Array.isArray(wildfires) || wildfires.length === 0) return false;
  for (const fire of wildfires) {
    if ((Number(fire?.remaining) || 0) <= 0) continue;
    if (fire.ignited && !fire.ignited.has(`${x},${y}`)) continue;
    return true;
  }
  return false;
}

function applyWildfireDamage(sim, fire, dt) {
  const dmg = WILDFIRE_CONFIG.damagePerSec * dt;
  for (const r of sim.rabbits) {
    if (!r.alive) continue;
    if (!isTileInWildfire(r.tileX, r.tileY, [fire])) continue;
    r.energy = clamp(r.energy - dmg, 0, RABBIT_CONFIG.maxEnergy);
    r.hunger = clamp(r.hunger + dmg * 0.5, 0, RABBIT_CONFIG.maxHunger);
    if (r.energy <= 0) { killEntity(r); r._deathLogged = true; addEvent(sim, 'death', `Rabbit #${r.id} perished in wildfire.`); }
  }
  for (const w of sim.wolves) {
    if (!w.alive) continue;
    if (!isTileInWildfire(w.tileX, w.tileY, [fire])) continue;
    w.energy = clamp(w.energy - dmg, 0, WOLF_CONFIG.maxEnergy);
    w.hunger = clamp(w.hunger + dmg * 0.45, 0, WOLF_CONFIG.maxHunger);
    if (w.energy <= 0) { killEntity(w); w._deathLogged = true; addEvent(sim, 'death', `Wolf #${w.id} perished in wildfire.`); }
  }
}

export function addEvent(sim, kind, message) {
  const ev = { id: sim._eventSeq++, kind, message, time: sim.time };
  sim.events.push(ev);
  if (sim.events.length > MAX_EVENTS) sim.events.splice(0, sim.events.length - MAX_EVENTS);
  return ev;
}

export function recordHistory(sim, force = false) {
  const grass = countGrass(sim.world);
  const sample = { t: sim.time, rabbits: sim.rabbits.length, wolves: sim.wolves.length, grass };
  if (!force && sim.history.length) {
    const last = sim.history[sim.history.length - 1];
    if (last.rabbits === sample.rabbits && last.wolves === sample.wolves && last.grass === sample.grass && (sample.t - last.t) < 2) return;
  }
  sim.history.push(sample);
  if (sim.history.length > MAX_HISTORY) sim.history.splice(0, sim.history.length - MAX_HISTORY);
}

function getWorldTraitSummary(world) {
  const details = getWorldTraitDetails(world);
  if (!details.length) return `Grass regrows in ${Number(world?.grassRegrowTime ?? WORLD_CONFIG.grassRegrowTime).toFixed(1)}s.`;
  return `Traits: ${details.map(t => t.name).join(', ')}.`;
}

function buildWorldIntro(sim) {
  const name = (sim.world.preset || 'meadow');
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  const rules = getWorldRules(sim.world);
  const traitText = rules.traits.length ? ` Traits: ${rules.traits.map(t => t.name).join(', ')}.` : '';
  return `A new ${label.toLowerCase()} world begins.${traitText}`;
}

export function countGrass(world) {
  let g = 0;
  for (let y = 0; y < world.height; y++) for (let x = 0; x < world.width; x++) if (world.tiles[y][x] === TILE_TYPES.GRASS) g++;
  return g;
}

export const SAVE_VERSION = 2;
const SUPPORTED_SAVE_VERSIONS = new Set([1, 2]);
const VALID_TILE_TYPES = new Set(Object.values(TILE_TYPES));

export function serializeSimulation(sim, worldName = 'Microverse') {
  return {
    version: SAVE_VERSION,
    worldName,
    time: Number(sim.time) || 0,
    world: {
      width: sim.world.width, height: sim.world.height, tileSize: sim.world.tileSize,
      tiles: sim.world.tiles.map(r => r.slice()),
      regrowTimers: sim.world.regrowTimers.map(r => r.slice()),
      preset: sim.world.preset || 'meadow',
      traits: Array.isArray(sim.world.traits) ? sim.world.traits.slice() : [],
      grassRegrowTime: Number(sim.world.grassRegrowTime ?? WORLD_CONFIG.grassRegrowTime),
      traitEffects: sim.world.traitEffects && typeof sim.world.traitEffects === 'object' ? { ...sim.world.traitEffects } : {}
    },
    stats: { ...sim.stats },
    rains: (sim.rains || []).map(r => ({ id: r.id, x: r.x, y: r.y, radius: r.radius, shape: r.shape, duration: r.duration, remaining: r.remaining })),
    blooms: (sim.blooms || []).map(b => ({ id: b.id, x: b.x, y: b.y, radius: b.radius, shape: b.shape, duration: b.duration, remaining: b.remaining })),
    sanctuaries: (sim.sanctuaries || []).map(s => ({ id: s.id, x: s.x, y: s.y, radius: s.radius, shape: s.shape, duration: s.duration, remaining: s.remaining })),
    wildfires: (sim.wildfires || []).map(f => ({ id: f.id, x: f.x, y: f.y, radius: f.radius, shape: f.shape, duration: f.duration, remaining: f.remaining, spreadTimer: f.spreadTimer, ignited: Array.from(f.ignited || []) })),
    rabbits: sim.rabbits.map(serializeEntity),
    wolves: sim.wolves.map(serializeEntity),
    events: sim.events.slice(-60),
    history: sim.history.slice(-120),
    idCounters: {
      rabbit: sim.rabbits.reduce((m,e)=>Math.max(m,e.id),0),
      wolf: sim.wolves.reduce((m,e)=>Math.max(m,e.id),0),
      rain: (sim.rains || []).reduce((m,e)=>Math.max(m,e.id||0),0),
      bloom: (sim.blooms || []).reduce((m,e)=>Math.max(m,e.id||0),0),
      sanctuary: (sim.sanctuaries || []).reduce((m,e)=>Math.max(m,e.id||0),0),
      wildfire: (sim.wildfires || []).reduce((m,e)=>Math.max(m,e.id||0),0)
    }
  };
}

export function hydrateSimulation(data) {
  const migrated = migrateSaveData(data);
  const w = migrated.world;
  const world = {
    width: w.width, height: w.height, tileSize: w.tileSize,
    tiles: w.tiles.map(r => r.slice()),
    regrowTimers: w.regrowTimers.map(r => r.slice()),
    preset: typeof w.preset === 'string' ? w.preset : 'meadow',
    traits: Array.isArray(w.traits) ? w.traits.filter(t => typeof t === 'string') : [],
    grassRegrowTime: Number.isFinite(Number(w.grassRegrowTime)) ? clamp(Number(w.grassRegrowTime), 6, 60) : Number(WORLD_CONFIG.grassRegrowTime),
    traitEffects: w.traitEffects && typeof w.traitEffects === 'object' ? { ...w.traitEffects } : {}
  };
  const sim = {
    world,
    rabbits: [], wolves: [],
    rains: Array.isArray(migrated.rains) ? migrated.rains.map(r => sanitizeRain(r, world)).filter(Boolean) : [],
    blooms: Array.isArray(migrated.blooms) ? migrated.blooms.map(b => sanitizeBloom(b, world)).filter(Boolean) : [],
    sanctuaries: Array.isArray(migrated.sanctuaries) ? migrated.sanctuaries.map(s => sanitizeSanctuary(s, world)).filter(Boolean) : [],
    wildfires: Array.isArray(migrated.wildfires) ? migrated.wildfires.map(f => sanitizeWildfire(f, world)).filter(Boolean) : [],
    stats: normalizeStats(migrated.stats),
    time: Math.max(0, Number(migrated.time) || 0),
    events: Array.isArray(migrated.events) ? migrated.events.slice(-MAX_EVENTS).map(sanitizeEvent).filter(Boolean) : [],
    history: Array.isArray(migrated.history) ? migrated.history.slice(-MAX_HISTORY).map(sanitizeHistory).filter(Boolean) : [],
    _historyTimer: 0, _eventSeq: 1, _regrowBatch: 0, _regrowFlush: 0, _rainSeq: 1, _bloomSeq: 1, _sanctuarySeq: 1, _wildfireSeq: 1
  };
  setIdCounters(migrated.idCounters?.rabbit || 0, migrated.idCounters?.wolf || 0);
  for (const r of (migrated.rabbits || [])) {
    if (!r || typeof r !== 'object') continue;
    const e = createRabbit(clampInt(r.tileX ?? r.x, 0, world.width - 1), clampInt(r.tileY ?? r.y, 0, world.height - 1), r);
    Object.assign(e, safeEntityFields(r));
    e.type = 'rabbit'; sanitizeEntityPosition(e, world);
    if (e.memory) { e.memory.x = clampInt(e.memory.x, 0, world.width - 1); e.memory.y = clampInt(e.memory.y, 0, world.height - 1); }
    if (!isWalkable(world, e.tileX, e.tileY)) { const s = getRandomWalkableTile(world); if (s) sanitizePlace(e, s.x, s.y); }
    if (e.energy > 0 && e.age < e.maxAge) e.alive = true; else e.alive = false;
    if (e.alive) sim.rabbits.push(e);
  }
  for (const wEnt of (migrated.wolves || [])) {
    if (!wEnt || typeof wEnt !== 'object') continue;
    const e = createWolf(clampInt(wEnt.tileX ?? wEnt.x, 0, world.width - 1), clampInt(wEnt.tileY ?? wEnt.y, 0, world.height - 1), wEnt);
    Object.assign(e, safeEntityFields(wEnt));
    e.type = 'wolf'; e.successfulHunts = Math.max(0, Math.round(Number(wEnt.successfulHunts) || 0)); e.targetRabbitId = wEnt.targetRabbitId ?? null;
    sanitizeEntityPosition(e, world);
    if (e.memory) { e.memory.x = clampInt(e.memory.x, 0, world.width - 1); e.memory.y = clampInt(e.memory.y, 0, world.height - 1); }
    if (!isWalkable(world, e.tileX, e.tileY)) { const s = getRandomWalkableTile(world); if (s) sanitizePlace(e, s.x, s.y); }
    if (e.energy > 0 && e.age < e.maxAge) e.alive = true; else e.alive = false;
    if (e.alive) sim.wolves.push(e);
  }
  setIdCounters(
    sim.rabbits.reduce((m, e) => Math.max(m, e.id), migrated.idCounters?.rabbit || 0),
    sim.wolves.reduce((m, e) => Math.max(m, e.id), migrated.idCounters?.wolf || 0)
  );
  sim.season = getSeasonForTime(sim.time);
  sim._rainSeq = sim.rains.reduce((m, r) => Math.max(m, r.id || 0), migrated.idCounters?.rain || 0) + 1;
  sim._bloomSeq = sim.blooms.reduce((m, b) => Math.max(m, b.id || 0), migrated.idCounters?.bloom || 0) + 1;
  sim._sanctuarySeq = sim.sanctuaries.reduce((m, s) => Math.max(m, s.id || 0), migrated.idCounters?.sanctuary || 0) + 1;
  sim._wildfireSeq = sim.wildfires.reduce((m, f) => Math.max(m, f.id || 0), migrated.idCounters?.wildfire || 0) + 1;
  sim._eventSeq = sim.events.reduce((m, e) => Math.max(m, e.id || 0), 0) + 1;
  if (!sim.history.length) recordHistory(sim, true);
  return sim;
}

function migrateSaveData(data) {
  if (!data || typeof data !== 'object') throw new Error('Invalid save data');
  const version = data.version == null ? 1 : Number(data.version);
  if (!Number.isFinite(version) || !SUPPORTED_SAVE_VERSIONS.has(version)) throw new Error('Unsupported save version');
  const source = version === 1 ? migrateV1ToV2(data) : data;
  return normalizeSaveV2(source);
}

function migrateV1ToV2(data) {
  const w = data.world || {};
  return {
    ...data,
    version: 2,
    world: {
      ...w,
      preset: typeof w.preset === 'string' ? w.preset : 'meadow',
      traits: Array.isArray(w.traits) ? w.traits : [],
      grassRegrowTime: Number.isFinite(Number(w.grassRegrowTime)) ? Number(w.grassRegrowTime) : Number(WORLD_CONFIG.grassRegrowTime),
      traitEffects: w.traitEffects && typeof w.traitEffects === 'object' ? w.traitEffects : {}
    }
  };
}

function normalizeSaveV2(data) {
  if (!data.world || typeof data.world !== 'object' || !Array.isArray(data.world.tiles)) throw new Error('Invalid world data');
  const w = data.world;
  const width = clampInt(w.width, 8, 128);
  const height = clampInt(w.height, 8, 128);
  const tileSize = clampInt(w.tileSize, 8, 64);
  const tiles = normalizeTiles(w.tiles, width, height);
  const regrowTimers = normalizeRegrowTimers(w.regrowTimers, width, height);
  return {
    version: 2,
    worldName: typeof data.worldName === 'string' ? data.worldName : 'Microverse',
    time: Math.max(0, Number(data.time) || 0),
    world: {
      width, height, tileSize, tiles, regrowTimers,
      preset: typeof w.preset === 'string' ? w.preset : 'meadow',
      traits: Array.isArray(w.traits) ? w.traits.filter(t => typeof t === 'string').slice(0, 3) : [],
      grassRegrowTime: Number.isFinite(Number(w.grassRegrowTime)) ? clamp(Number(w.grassRegrowTime), 6, 60) : Number(WORLD_CONFIG.grassRegrowTime),
      traitEffects: w.traitEffects && typeof w.traitEffects === 'object' ? { ...w.traitEffects } : {}
    },
    stats: normalizeStats(data.stats),
    rains: Array.isArray(data.rains) ? data.rains : [],
    blooms: Array.isArray(data.blooms) ? data.blooms : [],
    sanctuaries: Array.isArray(data.sanctuaries) ? data.sanctuaries : [],
    wildfires: Array.isArray(data.wildfires) ? data.wildfires : [],
    rabbits: Array.isArray(data.rabbits) ? data.rabbits : [],
    wolves: Array.isArray(data.wolves) ? data.wolves : [],
    events: Array.isArray(data.events) ? data.events : [],
    history: Array.isArray(data.history) ? data.history : [],
    idCounters: data.idCounters && typeof data.idCounters === 'object' ? data.idCounters : {}
  };
}

function normalizeTiles(tiles, width, height) {
  const out = Array.from({ length: height }, () => Array(width).fill(TILE_TYPES.GRASS));
  for (let y = 0; y < height; y++) {
    const row = Array.isArray(tiles[y]) ? tiles[y] : [];
    for (let x = 0; x < width; x++) out[y][x] = VALID_TILE_TYPES.has(row[x]) ? row[x] : TILE_TYPES.GRASS;
  }
  return out;
}

function normalizeRegrowTimers(timers, width, height) {
  const out = Array.from({ length: height }, () => Array(width).fill(0));
  if (!Array.isArray(timers)) return out;
  for (let y = 0; y < height; y++) {
    const row = Array.isArray(timers[y]) ? timers[y] : [];
    for (let x = 0; x < width; x++) {
      const v = Number(row[x]);
      out[y][x] = Number.isFinite(v) && v > 0 ? Math.min(120, v) : 0;
    }
  }
  return out;
}

function normalizeStats(stats) {
  const s = stats && typeof stats === 'object' ? stats : {};
  const n = (k) => Math.max(0, Math.round(Number(s[k]) || 0));
  return { rabbitBirths: n('rabbitBirths'), rabbitDeaths: n('rabbitDeaths'), wolfBirths: n('wolfBirths'), wolfDeaths: n('wolfDeaths'), successfulHunts: n('successfulHunts') };
}

function sanitizeEvent(ev) {
  if (!ev || typeof ev !== 'object' || typeof ev.message !== 'string') return null;
  return { id: Math.max(0, Math.round(Number(ev.id) || 0)), kind: typeof ev.kind === 'string' ? ev.kind : 'info', message: ev.message.slice(0, 160), time: Math.max(0, Number(ev.time) || 0) };
}

function sanitizeHistory(h) {
  if (!h || typeof h !== 'object') return null;
  return { t: Math.max(0, Number(h.t) || 0), rabbits: Math.max(0, Math.round(Number(h.rabbits) || 0)), wolves: Math.max(0, Math.round(Number(h.wolves) || 0)), grass: Math.max(0, Math.round(Number(h.grass) || 0)) };
}

function sanitizeRain(r, world) {
  if (!r || typeof r !== 'object') return null;
  const duration = clamp(Number(r.duration) || RAIN_CONFIG.duration, 1, 120);
  const remaining = clamp(Number(r.remaining), 0, duration);
  if (remaining <= 0) return null;
  return {
    id: Math.max(0, Math.round(Number(r.id) || 0)),
    x: clampInt(r.x, 0, world.width - 1),
    y: clampInt(r.y, 0, world.height - 1),
    radius: clampInt(r.radius ?? Math.floor(RAIN_CONFIG.brushSize / 2), 0, 8),
    shape: r.shape === 'round' ? 'round' : 'square',
    duration,
    remaining
  };
}

function sanitizeBloom(b, world) {
  if (!b || typeof b !== 'object') return null;
  const duration = clamp(Number(b.duration) || BLOOM_CONFIG.duration, 1, 120);
  const remaining = clamp(Number(b.remaining), 0, duration);
  if (remaining <= 0) return null;
  return {
    id: Math.max(0, Math.round(Number(b.id) || 0)),
    x: clampInt(b.x, 0, world.width - 1),
    y: clampInt(b.y, 0, world.height - 1),
    radius: clampInt(b.radius ?? Math.floor(BLOOM_CONFIG.brushSize / 2), 0, 8),
    shape: b.shape === 'round' ? 'round' : 'square',
    duration,
    remaining
  };
}

function sanitizeSanctuary(s, world) {
  if (!s || typeof s !== 'object') return null;
  const duration = clamp(Number(s.duration) || SANCTUARY_CONFIG.duration, 1, 120);
  const remaining = clamp(Number(s.remaining), 0, duration);
  if (remaining <= 0) return null;
  return {
    id: Math.max(0, Math.round(Number(s.id) || 0)),
    x: clampInt(s.x, 0, world.width - 1),
    y: clampInt(s.y, 0, world.height - 1),
    radius: clampInt(s.radius ?? Math.floor(SANCTUARY_CONFIG.brushSize / 2), 0, 8),
    shape: s.shape === 'round' ? 'round' : 'square',
    duration,
    remaining
  };
}

function sanitizeWildfire(f, world) {
  if (!f || typeof f !== 'object') return null;
  const duration = clamp(Number(f.duration) || WILDFIRE_CONFIG.duration, 1, 120);
  const remaining = clamp(Number(f.remaining), 0, duration);
  if (remaining <= 0) return null;
  const x = clampInt(f.x, 0, world.width - 1);
  const y = clampInt(f.y, 0, world.height - 1);
  const radius = clampInt(f.radius ?? Math.floor(WILDFIRE_CONFIG.brushSize / 2), 0, 8);
  const shape = f.shape === 'round' ? 'round' : 'square';
  const ignitedArr = Array.isArray(f.ignited) ? f.ignited : [];
  const ignited = new Set();
  for (const k of ignitedArr) {
    if (typeof k !== 'string') continue;
    const [sx, sy] = k.split(',').map(n => clampInt(n, 0, 999));
    if (sx < 0 || sy < 0 || sx >= world.width || sy >= world.height) continue;
    if (world.tiles[sy]?.[sx] === TILE_TYPES.WATER) continue;
    const dx = sx - x, dy = sy - y;
    if (shape === 'round' ? dx*dx + dy*dy <= radius*radius : Math.abs(dx)<=radius && Math.abs(dy)<=radius) ignited.add(`${sx},${sy}`);
  }
  if (ignited.size === 0 && world.tiles[y]?.[x] !== TILE_TYPES.WATER) ignited.add(`${x},${y}`);
  if (ignited.size === 0) return null;
  return { id: Math.max(0, Math.round(Number(f.id) || 0)), x, y, radius, shape, duration, remaining, spreadTimer: Math.max(0, Number(f.spreadTimer) || 0), ignited };
}

function serializeEntity(e) {
  return {
    id: e.id, x: e.tileX, y: e.tileY, energy: e.energy, hunger: e.hunger, age: e.age,
    reproductionCooldown: e.reproductionCooldown, state: e.state, alive: e.alive,
    moveSpeed: e.moveSpeed, hungerRate: e.hungerRate, visionRange: e.visionRange, maxAge: e.maxAge,
    eatTimer: e.eatTimer, restTimer: e.restTimer, direction: e.direction, successfulHunts: e.successfulHunts,
    memory: e.memory && Number(e.memory.ttl) > 0 ? { kind: e.memory.kind, x: e.memory.x, y: e.memory.y, ttl: Number(e.memory.ttl) } : null
  };
}
function safeEntityFields(r) {
  const m = r.memory && typeof r.memory === 'object' ? r.memory : null;
  const memory = m && (m.kind === 'food' || m.kind === 'danger' || m.kind === 'migrate') && Number(m.ttl) > 0 ? { kind: m.kind, x: Math.round(Number(m.x)||0), y: Math.round(Number(m.y)||0), ttl: Math.max(0, Number(m.ttl)||0) } : null;
  return {
    energy: Number(r.energy), hunger: Number(r.hunger), age: Number(r.age),
    reproductionCooldown: Number(r.reproductionCooldown)||0, state: typeof r.state==='string'?r.state:'wandering',
    moveSpeed: Number(r.moveSpeed), hungerRate: Number(r.hungerRate), visionRange: r.visionRange!=null?Number(r.visionRange):undefined,
    maxAge: Number(r.maxAge), eatTimer: Number(r.eatTimer)||0, restTimer: Number(r.restTimer)||0,
    direction: typeof r.direction==='string'?r.direction:'down', memory
  };
}
function sanitizePlace(e,x,y){ e.tileX=x;e.tileY=y;e.x=x;e.y=y;e.prevX=x;e.prevY=y;e.targetX=x;e.targetY=y;e.moveProgress=1; }

function killEntity(e) { e.alive = false; e.energy = 0; if (e.state !== 'dead') e.state = 'dead'; }
function placeEntityAt(e,x,y){ e.tileX=x;e.tileY=y;e.x=x;e.y=y;e.prevX=x;e.prevY=y;e.targetX=x;e.targetY=y;e.moveProgress=1; }
function clamp(v,min,max){ return Math.max(min, Math.min(max, v)); }
function clampInt(v,min,max){ v = Math.round(Number(v)); if(!Number.isFinite(v)) v=min; return Math.max(min, Math.min(max,v)); }

function speedForRabbit(r) { return r.moveSpeed + (isRabbitFleeing(r) ? RABBIT_CONFIG.fleeSpeedBonus : 0); }
function speedForWolf(w) { return w.moveSpeed + ((w.state === 'chasing' || w.state === 'hunting') ? WOLF_CONFIG.chaseSpeedBonus : 0); }
function isRabbitFleeing(r) { return r.state === 'fleeing' || r.state === 'migrating'; }

function cardinalFrom(x, y) { return [ { x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 } ]; }
function directionFrom(fx, fy, tx, ty) { if (tx > fx) return 'right'; if (tx < fx) return 'left'; if (ty > fy) return 'down'; return 'up'; }
function inBounds(world, x, y) { return x >= 0 && y >= 0 && x < world.width && y < world.height; }
function manhattan(ax, ay, bx, by) { return Math.abs(ax - bx) + Math.abs(ay - by); }
function euclid(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function entityDistance(a, b) { const pa = getEntityRenderPos(a), pb = getEntityRenderPos(b); return euclid(pa.x, pa.y, pb.x, pb.y); }
function rand(min, max) { return Math.random() * (max - min) + min; }
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
function hash(x, y) { let h = x * 374761393 + y * 668265263; h = (h ^ (h >> 13)) * 1274126177; return Math.abs(h ^ (h >> 16)); }
