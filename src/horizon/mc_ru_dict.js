// Словарь соответствий русских названий (со словоформами, падежами и опечатками) -> ванильные ID Minecraft 1.21.6 / 26.3,
// категории снаряжения по лучшему тиру и соответствия блок -> дроп.
import { stemRu, damerauLevenshtein } from './nlp/ru_morphology.js';

export const BLOCK_FAMILIES = {
    wood: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log', 'poplar_log', 'crimson_stem', 'warped_stem'],
    log: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log', 'poplar_log', 'crimson_stem', 'warped_stem'],
    stone: ['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff'],
    ore: ['coal_ore', 'deepslate_coal_ore', 'iron_ore', 'deepslate_iron_ore', 'copper_ore', 'deepslate_copper_ore', 'gold_ore', 'deepslate_gold_ore', 'redstone_ore', 'deepslate_redstone_ore', 'lapis_ore', 'deepslate_lapis_ore', 'diamond_ore', 'deepslate_diamond_ore', 'emerald_ore', 'deepslate_emerald_ore', 'nether_quartz_ore', 'nether_gold_ore'],
    planks: ['oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'pale_oak_planks', 'poplar_planks', 'bamboo_planks'],
    bed: ['red_bed', 'white_bed', 'blue_bed', 'green_bed', 'yellow_bed', 'black_bed', 'brown_bed', 'cyan_bed', 'gray_bed', 'light_blue_bed', 'light_gray_bed', 'lime_bed', 'magenta_bed', 'orange_bed', 'pink_bed', 'purple_bed'],
    chest: ['chest', 'barrel', 'trapped_chest', 'ender_chest'],
    storage: ['chest', 'barrel', 'trapped_chest', 'ender_chest'],
    wool: ['white_wool', 'black_wool', 'gray_wool', 'light_gray_wool', 'brown_wool', 'red_wool', 'blue_wool', 'yellow_wool', 'green_wool'],
    food: ['golden_carrot', 'golden_apple', 'enchanted_golden_apple', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'apple', 'melon_slice', 'sweet_berries', 'carrot', 'beef', 'porkchop'],
    iron_ore: ['iron_ore', 'deepslate_iron_ore'],
    coal_ore: ['coal_ore', 'deepslate_coal_ore'],
    gold_ore: ['gold_ore', 'deepslate_gold_ore'],
    diamond_ore: ['diamond_ore', 'deepslate_diamond_ore'],
    copper_ore: ['copper_ore', 'deepslate_copper_ore'],
    redstone_ore: ['redstone_ore', 'deepslate_redstone_ore'],
    lapis_ore: ['lapis_ore', 'deepslate_lapis_ore'],
    emerald_ore: ['emerald_ore', 'deepslate_emerald_ore'],
};

export const GEAR_CATEGORIES = new Set([
    'sword', 'pickaxe', 'axe', 'shovel', 'hoe',
    'helmet', 'chestplate', 'leggings', 'boots',
    'armor', 'shield', 'weapon', 'tool', 'food',
]);

const TIER_SCORE = {
    netherite: 95,
    diamond: 85,
    iron: 70,
    chainmail: 58,
    stone: 50,
    copper: 45,
    golden: 38,
    leather: 28,
    wooden: 20,
};

const RU_LABELS = {
    log: 'дерево',
    wood: 'дерево',
    oak_log: 'дубовое бревно',
    birch_log: 'берёзовое бревно',
    spruce_log: 'еловое бревно',
    jungle_log: 'тропическое бревно',
    acacia_log: 'бревно акации',
    dark_oak_log: 'бревно тёмного дуба',
    cherry_log: 'вишнёвое бревно',
    mangrove_log: 'мангровое бревно',
    pale_oak_log: 'бревно бледного дуба',
    poplar_log: 'тополиное бревно',
    oak_planks: 'доски',
    planks: 'доски',
    stick: 'палки',
    stone: 'камень',
    cobblestone: 'булыжник',
    deepslate: 'глубинный сланец',
    cobbled_deepslate: 'дробленый сланец',
    leaf_litter: 'опавшие листья',
    cracked_polished_blackstone_bricks: 'потрескавшиеся полированные чернитные кирпичи',
    crying_obsidian: 'плачущий обсидиан',
    brown_mushroom: 'коричневый гриб',
    red_mushroom: 'красный гриб',
    end_crystal: 'кристалл Энда',
    dirt: 'землю',
    sand: 'песок',
    gravel: 'гравий',
    obsidian: 'обсидиан',
    coal_ore: 'угольную руду',
    deepslate_coal_ore: 'угольную руду',
    coal: 'уголь',
    charcoal: 'древесный уголь',
    iron_ore: 'железную руду',
    deepslate_iron_ore: 'железную руду',
    raw_iron: 'сырое железо',
    iron_ingot: 'железные слитки',
    iron: 'железо',
    gold_ore: 'золотую руду',
    deepslate_gold_ore: 'золотую руду',
    raw_gold: 'сырое золото',
    gold_ingot: 'золотые слитки',
    gold: 'золото',
    copper_ore: 'медную руду',
    deepslate_copper_ore: 'медную руду',
    raw_copper: 'сырую медь',
    copper_ingot: 'медные слитки',
    netherite_ingot: 'незеритовые слитки',
    diamond_ore: 'алмазную руду',
    deepslate_diamond_ore: 'алмазную руду',
    diamond: 'алмазы',
    emerald_ore: 'изумрудную руду',
    emerald: 'изумруды',
    lapis_ore: 'лазуритовую руду',
    lapis_lazuli: 'лазурит',
    redstone_ore: 'редстоуновую руду',
    redstone: 'редстоун',
    crafting_table: 'верстак',
    furnace: 'печь',
    chest: 'сундук',
    torch: 'факелы',
    red_bed: 'кровать',
    bed: 'кровать',
    white_wool: 'шерсть',
    bucket: 'ведро',
    oak_door: 'дверь',
    totem_of_undying: 'тотем бессмертия',
    shield: 'щит',
    mace: 'булаву',
    bow: 'лук',
    crossbow: 'арбалет',
    trident: 'трезубец',
    sword: 'меч',
    pickaxe: 'кирку',
    axe: 'топор',
    shovel: 'лопату',
    hoe: 'мотыгу',
    helmet: 'шлем',
    chestplate: 'нагрудник',
    leggings: 'поножи',
    boots: 'ботинки',
    armor: 'броню',
    food: 'еду',
    hostile: 'врагов',
    enchanted_golden_apple: 'зачарованное золотое яблоко',
    golden_apple: 'золотое яблоко',
    rotten_flesh: 'гнилую плоть',
    bread: 'хлеб',
    cooked_beef: 'стейк',
    cooked_porkchop: 'жареную свинину',
    cooked_chicken: 'жареную курицу',
    cooked_mutton: 'жареную баранину',
    cooked_cod: 'жареную треску',
    cooked_salmon: 'жареного лосося',
    beef: 'сырую говядину',
    porkchop: 'сырую свинину',
    baked_potato: 'печёный картофель',
    apple: 'яблоко',
    carrot: 'морковь',
    sweet_berries: 'сладкие ягоды',
    melon_slice: 'ломоть арбуза',
    ender_pearl: 'жемчуг эндера',
    bone: 'кость',
    string: 'нить',
    arrow: 'стрелы',
    spectral_arrow: 'спектральные стрелы',
    gunpowder: 'порох',
    leather: 'кожу',
    feather: 'перо',
    flint: 'кремень',
    flint_and_steel: 'огниво',
    shears: 'ножницы',
    fishing_rod: 'удочку',
    elytra: 'элитры',
    water_bucket: 'ведро воды',
    lava_bucket: 'ведро лавы',
    milk_bucket: 'ведро молока',
    netherrack: 'незерак',
    blackstone: 'чернит',
    basalt: 'базальт',
    nether_bricks: 'незер-кирпичи',
    soul_sand: 'песок душ',
    soul_soil: 'почву душ',
    magma_block: 'блок магмы',
    glowstone_dust: 'светопыль',
    quartz: 'незер-кварц',
    gold_nugget: 'кусочек золота',
    iron_nugget: 'кусочек железа',
    andesite: 'андезит',
    diorite: 'диорит',
    granite: 'гранит',
    tuff: 'туф',
    sandstone: 'песчаник',
    glass: 'стекло',
    bricks: 'кирпичи',
    clay: 'глину',
    ladder: 'лестницу',
    oak_boat: 'лодку',
    oak_sapling: 'саженец',
    saddle: 'седло',
    experience_bottle: 'пузырёк опыта',
    slime_ball: 'слизь',
    spider_eye: 'паучий глаз',
    wither_skeleton_skull: 'череп визер-скелета',
    coal_block: 'угольный блок',
    iron_block: 'железный блок',
    gold_block: 'золотой блок',
    diamond_block: 'алмазный блок',
    creeper: 'крипера',
    zombie: 'зомби',
    skeleton: 'скелета',
    spider: 'паука',
    cave_spider: 'пещерного паука',
    enderman: 'эндермена',
    iron_golem: 'железного голема',
    snow_golem: 'снежного голема',
    piglin: 'пиглина',
    piglin_brute: 'жестокого пиглина',
    zombified_piglin: 'зиглина',
    hoglin: 'хоглина',
    zoglin: 'зоглина',
    wither_skeleton: 'визер-скелета',
    magma_cube: 'магмового куба',
    blaze: 'ифрита',
    ghast: 'гаста',
    shulker: 'шалкера',
    warden: 'вардена',
    breeze: 'бриза',
    bogged: 'болотника',
    creaking: 'скрипуна',
    strider: 'страйдера',
    ravager: 'разорителя',
    evoker: 'вызывателя',
    vex: 'досаждателя',
    drowned: 'утопленника',
    witch: 'ведьму',
    phantom: 'фантома',
    pillager: 'разбойника',
    vindicator: 'поборника',
    slime: 'слизня',
    silverfish: 'чешуйницу',
    endermite: 'эндермита',
    stray: 'зимогора',
    husk: 'кадавра',
    guardian: 'стража',
    elder_guardian: 'древнего стража',
    wither: 'иссушителя',
    ender_dragon: 'дракона края',
    villager: 'жителя',
    wandering_trader: 'странствующего торговца',
    pig: 'свинью',
    cow: 'корову',
    sheep: 'овцу',
    chicken: 'курицу',
    wolf: 'волка',
    horse: 'лошадь',
    fox: 'лису',
    cat: 'кошку',
    bee: 'пчелу',
    axolotl: 'аксолотля',
    allay: 'тихоню',
    sniffer: 'нюхача',
    armadillo: 'броненосца',
    camel: 'верблюда',
    frog: 'лягушку',
    panda: 'панду',
    polar_bear: 'белого медведя',
    dolphin: 'дельфина',
    turtle: 'черепаху',
    squid: 'спрута',
    glow_squid: 'светящегося спрута',
    bat: 'летучую мышь',
    parrot: 'попугая',
    rabbit: 'кролика',
    llama: 'ламу',
    goat: 'козу',
    blaze_rod: 'стержни ифрита',
    blaze_powder: 'огненный порошок',
    ghast_tear: 'слезу гаста',
    ender_eye: 'око эндера',
    potion: 'зелье',
    splash_potion: 'взрывное зелье',
    lingering_potion: 'туманное зелье',
    ancient_debris: 'древние обломки',
    netherite_scrap: 'незеритовый лом',
    golden_carrot: 'золотую морковь',
    netherite_upgrade_smithing_template: 'незеритовое улучшение',
    armor_trim_smithing_template: 'отделку брони (кузнечный шаблон)',
    sentry_armor_trim_smithing_template: 'отделку «Страж»',
    vex_armor_trim_smithing_template: 'отделку «Досаждатель»',
    wild_armor_trim_smithing_template: 'отделку «Дебри»',
    coast_armor_trim_smithing_template: 'отделку «Побережье»',
    dune_armor_trim_smithing_template: 'отделку «Дюна»',
    wayfinder_armor_trim_smithing_template: 'отделку «Искатель»',
    raiser_armor_trim_smithing_template: 'отделку «Собиратель»',
    shaper_armor_trim_smithing_template: 'отделку «Скульптор»',
    host_armor_trim_smithing_template: 'отделку «Вождь»',
    ward_armor_trim_smithing_template: 'отделку «Хранитель»',
    silence_armor_trim_smithing_template: 'отделку «Тишина»',
    tide_armor_trim_smithing_template: 'отделку «Прилив»',
    snout_armor_trim_smithing_template: 'отделку «Рыло»',
    rib_armor_trim_smithing_template: 'отделку «Ребро»',
    eye_armor_trim_smithing_template: 'отделку «Око»',
    spire_armor_trim_smithing_template: 'отделку «Шпиль»',
    flow_armor_trim_smithing_template: 'отделку «Поток»',
    bolt_armor_trim_smithing_template: 'отделку «Болт»',
    enchanting_table: 'стол зачарований',
    smithing_table: 'кузнечный стол',
    anvil: 'наковальню',
    chipped_anvil: 'повреждённую наковальню',
    damaged_anvil: 'разбитую наковальню',
    grindstone: 'точило',
    brewing_stand: 'зельеварку',
    blast_furnace: 'плавильню',
    smoker: 'коптильню',
    hopper: 'воронку',
    minecart: 'вагонетку',
    bamboo_raft: 'бамбуковый плот',
    oak_chest_boat: 'лодку с сундуком',
    lead: 'поводок',
    name_tag: 'бирку',
    campfire: 'костёр',
    soul_campfire: 'костёр душ',
    sculk: 'скалк',
    sculk_sensor: 'скалк-сенсор',
    sculk_shrieker: 'скалк-крикун',
};

export function ruLabel(idOrCategory) {
    if (!idOrCategory) return 'предмет';
    const clean = String(idOrCategory).replace(/^minecraft:/, '');
    if (RU_LABELS[clean]) return RU_LABELS[clean];
    for (const [tier, tierRu] of [
        ['netherite_', 'незеритовый '],
        ['diamond_', 'алмазный '],
        ['iron_', 'железный '],
        ['stone_', 'каменный '],
        ['golden_', 'золотой '],
        ['wooden_', 'деревянный '],
        ['copper_', 'медный '],
        ['leather_', 'кожаный '],
        ['chainmail_', 'кольчужный '],
    ]) {
        if (clean.startsWith(tier)) {
            const rest = clean.slice(tier.length);
            if (RU_LABELS[rest]) return `${tierRu}${RU_LABELS[rest]}`;
        }
    }
    const suffixMap = [
        ['_planks', 'доски'],
        ['_log', 'бревно'],
        ['_stem', 'стебель'],
        ['_door', 'дверь'],
        ['_bed', 'кровать'],
        ['_wool', 'шерсть'],
        ['_boat', 'лодка'],
        ['_sapling', 'саженец'],
        ['_leaves', 'листва'],
        ['_stairs', 'ступени'],
        ['_slab', 'плита'],
        ['_fence', 'забор'],
        ['_ore', 'руда'],
        ['_ingot', 'слиток'],
        ['_nugget', 'самородок'],
    ];
    for (const [suf, label] of suffixMap) {
        if (clean.endsWith(suf)) return label;
    }
    return clean;
}

// Словоформы -> канонический ключ
const RU_ITEM_PREFIXES = [
    // Тотем, оружие, защита, редкий лут
    ['тотем', 'totem_of_undying'],
    ['стержен', 'blaze_rod'],
    ['стержн', 'blaze_rod'],
    ['ифрит', 'blaze_rod'],
    ['эфрит', 'blaze_rod'],
    ['гаст', 'ghast_tear'],
    ['око', 'ender_eye'],
    ['взрывн', 'splash_potion'],
    ['зель', 'potion'],
    ['обломк', 'ancient_debris'],
    ['золотой морков', 'golden_carrot'],
    ['булав', 'mace'],
    ['трезуб', 'trident'],
    ['арбалет', 'crossbow'],
    ['щит', 'shield'],
    ['элитр', 'elytra'],
    ['брон', 'armor'],
    ['доспех', 'armor'],

    // Инструменты и броня (категория — выбирает лучший тир в инвентаре, если материал не задан!)
    ['кирк', 'pickaxe'],
    ['топор', 'axe'],
    ['меч', 'sword'],
    ['лопат', 'shovel'],
    ['мотыг', 'hoe'],
    ['шлем', 'helmet'],
    ['каск', 'helmet'],
    ['шапк', 'helmet'],
    ['нагрудник', 'chestplate'],
    ['понож', 'leggings'],
    ['штан', 'leggings'],
    ['ботин', 'boots'],
    ['сапог', 'boots'],

    // Дерево и породы
    ['дубов', 'oak_log'],
    ['дуб', 'oak_log'],
    ['берез', 'birch_log'],
    ['елов', 'spruce_log'],
    ['сосн', 'spruce_log'],
    ['акац', 'acacia_log'],
    ['тропич', 'jungle_log'],
    ['темн', 'dark_oak_log'],
    ['вишн', 'cherry_log'],
    ['мангр', 'mangrove_log'],
    ['топол', 'poplar_log'],
    ['бледн', 'pale_oak_log'],
    ['бревн', 'log'],
    ['дерев', 'log'],
    ['древ', 'log'],
    ['доск', 'oak_planks'],
    ['палк', 'stick'],
    ['палоч', 'stick'],
    ['сажен', 'oak_sapling'],

    // Камни, земля, песок
    ['булыж', 'cobblestone'],
    ['камен', 'stone'],
    ['камн', 'stone'],
    ['сланец', 'deepslate'],
    ['глубин', 'deepslate'],
    ['земл', 'dirt'],
    ['дерн', 'dirt'],
    ['гряз', 'dirt'],
    ['песок', 'sand'],
    ['песк', 'sand'],
    ['грави', 'gravel'],
    ['глин', 'clay'],
    ['обсидиан', 'obsidian'],
    ['стекл', 'glass'],
    ['кирпич', 'bricks'],
    ['андезит', 'andesite'],
    ['диорит', 'diorite'],
    ['гранит', 'granite'],

    // Руды и слитки
    ['угл', 'coal_ore'],
    ['угол', 'coal_ore'],
    ['железн', 'iron_ore'],
    ['желез', 'iron'],
    ['золот', 'gold'],
    ['алмаз', 'diamond'],
    ['медн', 'copper'],
    ['мед', 'copper'],
    ['редстоун', 'redstone'],
    ['красн', 'redstone'],
    ['лазурит', 'lapis'],
    ['изумруд', 'emerald'],
    ['кварц', 'nether_quartz_ore'],
    ['руд', 'ore'],
    ['слит', 'iron_ingot'],

    // Верстаки, печи, освещение, мебель, мелочи
    ['верстак', 'crafting_table'],
    ['печ', 'furnace'],
    ['сундук', 'chest'],
    ['бочк', 'barrel'],
    ['кроват', 'red_bed'],
    ['факел', 'torch'],
    ['двер', 'oak_door'],
    ['лестниц', 'ladder'],
    ['лодк', 'oak_boat'],
    ['ведро', 'bucket'],
    ['ведр', 'bucket'],
    ['шерст', 'white_wool'],
    ['нит', 'string'],
    ['кож', 'leather'],
    ['перк', 'ender_pearl'],
    ['эндерперл', 'ender_pearl'],
    ['пер', 'feather'],
    ['кост', 'bone'],
    ['порох', 'gunpowder'],
    ['жемчуг', 'ender_pearl'],
    ['стрел', 'arrow'],
    ['лук', 'bow'],
    ['удоч', 'fishing_rod'],
    ['ножниц', 'shears'],
    ['огнив', 'flint_and_steel'],
    ['зажигалк', 'flint_and_steel'],
    ['кремн', 'flint'],
    ['яблок', 'apple'],
    ['гепл', 'golden_apple'],
    ['гэпл', 'golden_apple'],
    ['чарк', 'enchanted_golden_apple'],
    ['чаровальн', 'enchanting_table'],
    ['наковальн', 'anvil'],
    ['точил', 'grindstone'],
    ['зельеварк', 'brewing_stand'],
    ['плавильн', 'blast_furnace'],
    ['коптильн', 'smoker'],
    ['воронк', 'hopper'],
    ['вагонетк', 'minecart'],
    ['плот', 'bamboo_raft'],
    ['поводок', 'lead'],
    ['поводк', 'lead'],
    ['бирк', 'name_tag'],
    ['костер', 'campfire'],
    ['костр', 'campfire'],
    ['скалк', 'sculk'],

    // Еда
    ['хлеб', 'bread'],
    ['пшениц', 'wheat'],
    ['семен', 'wheat_seeds'],
    ['картош', 'potato'],
    ['свекл', 'beetroot'],
    ['стейк', 'cooked_beef'],
    ['говядин', 'cooked_beef'],
    ['свинин', 'cooked_porkchop'],
    ['баранин', 'cooked_mutton'],
    ['куриц', 'cooked_chicken'],
    ['рыб', 'cooked_cod'],
    ['лосос', 'cooked_salmon'],
    ['морков', 'carrot'],
    ['карто', 'baked_potato'],
    ['мяс', 'cooked_beef'],
    ['ед', 'food'],
    ['пищ', 'food'],
    ['хавк', 'food'],
];

const RU_MATERIAL_PREFIXES = [
    ['деревян', 'wooden'],
    ['камен', 'stone'],
    ['железн', 'iron'],
    ['золот', 'golden'],
    ['алмазн', 'diamond'],
    ['незерит', 'netherite'],
    ['медн', 'copper'],
    ['кожан', 'leather'],
    ['кольчуж', 'chainmail'],
];

const RU_MOB_PREFIXES = [
    ['кристал', 'end_crystal'],
    ['эндер кристал', 'end_crystal'],
    ['враг', 'hostile'],
    ['монстр', 'hostile'],
    ['моб', 'hostile'],
    ['нежит', 'hostile'],
    ['зомб', 'zombie'],
    ['скелет', 'skeleton'],
    ['крипер', 'creeper'],
    ['криппер', 'creeper'],
    ['паук', 'spider'],
    ['эндермен', 'enderman'],
    ['странник', 'enderman'],
    ['ведьм', 'witch'],
    ['фантом', 'phantom'],
    ['утоплен', 'drowned'],
    ['разбойник', 'pillager'],
    ['поборник', 'vindicator'],
    ['слиз', 'slime'],
    ['голем', 'iron_golem'],
    ['свин', 'pig'],
    ['коров', 'cow'],
    ['овц', 'sheep'],
    ['овец', 'sheep'],
    ['куриц', 'chicken'],
    ['волк', 'wolf'],
    ['лошад', 'horse'],
    ['жител', 'villager'],
    ['страж', 'guardian'],
    ['ифрит', 'blaze'],
    ['эфрит', 'blaze'],
    ['блейз', 'blaze'],
    ['гаст', 'ghast'],
    ['кадавр', 'husk'],
    ['пиглин', 'piglin'],
    ['брут', 'piglin_brute'],
    ['свинозомб', 'zombified_piglin'],
    ['зиглин', 'zombified_piglin'],
    ['хоглин', 'hoglin'],
    ['зоглин', 'zoglin'],
    ['визер', 'wither_skeleton'],
    ['иссушит', 'wither'],
    ['магм', 'magma_cube'],
    ['шалкер', 'shulker'],
    ['варден', 'warden'],
    ['хранител', 'warden'],
    ['бриз', 'breeze'],
    ['болотник', 'bogged'],
    ['скрипун', 'creaking'],
    ['страйдер', 'strider'],
    ['лавомер', 'strider'],
    ['разорител', 'ravager'],
    ['вызывател', 'evoker'],
    ['досаждател', 'vex'],
    ['чешуйниц', 'silverfish'],
    ['эндермит', 'endermite'],
    ['пещерн', 'cave_spider'],
    ['снеговик', 'snow_golem'],
    ['торгов', 'wandering_trader'],
    ['лис', 'fox'],
    ['кошк', 'cat'],
    ['кот', 'cat'],
    ['пчел', 'bee'],
    ['аксолот', 'axolotl'],
    ['тихон', 'allay'],
    ['алла', 'allay'],
    ['нюхач', 'sniffer'],
    ['броненос', 'armadillo'],
    ['верблюд', 'camel'],
    ['лягуш', 'frog'],
    ['панд', 'panda'],
    ['медвед', 'polar_bear'],
    ['дельфин', 'dolphin'],
    ['черепах', 'turtle'],
    ['спрут', 'squid'],
    ['летуч', 'bat'],
    ['попуга', 'parrot'],
    ['кролик', 'rabbit'],
    ['лам', 'llama'],
    ['коз', 'goat'],
    ['зимогор', 'stray'],
    ['дракон', 'ender_dragon'],
    ['древн', 'elder_guardian'],
];

const RU_EXACT_ALIASES = {
    log: 'log',
    logs: 'log',
    wood: 'log',
    tree: 'log',
    stone: 'stone',
    cobble: 'cobblestone',
    cobblestone: 'cobblestone',
    coal: 'coal_ore',
    iron: 'iron',
    gold: 'gold',
    diamond: 'diamond',
    diamonds: 'diamond',
    copper: 'copper',
    bed: 'red_bed',
    chest: 'chest',
    furnace: 'furnace',
    table: 'crafting_table',
    crafting_table: 'crafting_table',
    torch: 'torch',
    planks: 'oak_planks',
    sticks: 'stick',
    stick: 'stick',
    totem: 'totem_of_undying',
    shield: 'shield',
    sword: 'sword',
    pickaxe: 'pickaxe',
    axe: 'axe',
    shovel: 'shovel',
    hoe: 'hoe',
    armor: 'armor',
    food: 'food',
    hostile: 'hostile',
    hostiles: 'hostile',
    mobs: 'hostile',
    enemies: 'hostile',
};

const ARMOR_TRIM_PREFIXES = [
    ['страж', 'sentry_armor_trim_smithing_template'],
    ['часов', 'sentry_armor_trim_smithing_template'],
    ['векс', 'vex_armor_trim_smithing_template'],
    ['досаждат', 'vex_armor_trim_smithing_template'],
    ['дебр', 'wild_armor_trim_smithing_template'],
    ['дик', 'wild_armor_trim_smithing_template'],
    ['берег', 'coast_armor_trim_smithing_template'],
    ['побереж', 'coast_armor_trim_smithing_template'],
    ['дюн', 'dune_armor_trim_smithing_template'],
    ['искат', 'wayfinder_armor_trim_smithing_template'],
    ['путевод', 'wayfinder_armor_trim_smithing_template'],
    ['собират', 'raiser_armor_trim_smithing_template'],
    ['скульпт', 'shaper_armor_trim_smithing_template'],
    ['вожд', 'host_armor_trim_smithing_template'],
    ['хозяин', 'host_armor_trim_smithing_template'],
    ['хранит', 'ward_armor_trim_smithing_template'],
    ['варден', 'ward_armor_trim_smithing_template'],
    ['тишин', 'silence_armor_trim_smithing_template'],
    ['тихо', 'silence_armor_trim_smithing_template'],
    ['прилив', 'tide_armor_trim_smithing_template'],
    ['рыл', 'snout_armor_trim_smithing_template'],
    ['пятак', 'snout_armor_trim_smithing_template'],
    ['пятач', 'snout_armor_trim_smithing_template'],
    ['ребр', 'rib_armor_trim_smithing_template'],
    ['око', 'eye_armor_trim_smithing_template'],
    ['глаз', 'eye_armor_trim_smithing_template'],
    ['шпил', 'spire_armor_trim_smithing_template'],
    ['поток', 'flow_armor_trim_smithing_template'],
    ['болт', 'bolt_armor_trim_smithing_template'],
    ['молни', 'bolt_armor_trim_smithing_template'],
];

export const LOOT_SOURCE_HINTS = {
    netherite_upgrade_smithing_template: {
        whereRu: 'в сундуках бастионов в Незере (в сокровищнице — 100%)',
        structureCmd: 'найди бастион',
        dimension: 'the_nether',
    },
    armor_trim_smithing_template: {
        whereRu: 'в сундуках структур (бастион, древний город, крепость, храм, затонувший корабль, дворец испытаний)',
        structureCmd: 'найди бастион',
    },
    silence_armor_trim_smithing_template: {
        whereRu: 'в сундуках древнего города',
        structureCmd: 'найди древний город',
    },
    ward_armor_trim_smithing_template: {
        whereRu: 'в сундуках древнего города',
        structureCmd: 'найди древний город',
    },
    snout_armor_trim_smithing_template: {
        whereRu: 'в сундуках бастионов в Незере',
        structureCmd: 'найди бастион',
        dimension: 'the_nether',
    },
    rib_armor_trim_smithing_template: {
        whereRu: 'в сундуках адской крепости в Незере',
        structureCmd: 'найди адскую крепость',
        dimension: 'the_nether',
    },
    eye_armor_trim_smithing_template: {
        whereRu: 'в сундуках крепости Энда',
        structureCmd: 'найди портал в энд',
    },
    spire_armor_trim_smithing_template: {
        whereRu: 'в сундуках города Энда',
        structureCmd: 'найди город энда',
        dimension: 'the_end',
    },
    elytra: {
        whereRu: 'на кораблях города Энда',
        structureCmd: 'найди город энда',
        dimension: 'the_end',
    },
    flow_armor_trim_smithing_template: {
        whereRu: 'в хранилищах дворца испытаний',
        structureCmd: 'найди дворец испытаний',
    },
    bolt_armor_trim_smithing_template: {
        whereRu: 'в хранилищах дворца испытаний',
        structureCmd: 'найди дворец испытаний',
    },
    sentry_armor_trim_smithing_template: {
        whereRu: 'в сундуках аванпоста разбойников',
        structureCmd: 'найди аванпост',
    },
    vex_armor_trim_smithing_template: {
        whereRu: 'в сундуках лесного особняка',
        structureCmd: 'найди особняк',
    },
    dune_armor_trim_smithing_template: {
        whereRu: 'в сундуках пустынного храма',
        structureCmd: 'найди пирамиду',
    },
    wild_armor_trim_smithing_template: {
        whereRu: 'в сундуках храма джунглей',
        structureCmd: 'найди храм джунглей',
    },
    coast_armor_trim_smithing_template: {
        whereRu: 'в сундуках затонувшего корабля',
        structureCmd: 'найди корабль',
    },
    tide_armor_trim_smithing_template: {
        whereRu: 'в подводном монументе (выпадает с древнего стража)',
        structureCmd: 'найди монумент',
    },
    wayfinder_armor_trim_smithing_template: {
        whereRu: 'в подозрительном гравии на тропе руин',
        structureCmd: 'найди тропу руин',
    },
    raiser_armor_trim_smithing_template: {
        whereRu: 'в подозрительном гравии на тропе руин',
        structureCmd: 'найди тропу руин',
    },
    shaper_armor_trim_smithing_template: {
        whereRu: 'в подозрительном гравии на тропе руин',
        structureCmd: 'найди тропу руин',
    },
    host_armor_trim_smithing_template: {
        whereRu: 'в подозрительном гравии на тропе руин',
        structureCmd: 'найди тропу руин',
    },
    totem_of_undying: {
        whereRu: 'при победе над вызывателем в лесном особняке или рейде',
        structureCmd: 'найди особняк',
    },
    enchanted_golden_apple: {
        whereRu: 'в сундуках данжей, древнего города, бастионов и храмов',
        structureCmd: 'найди древний город',
    },
    saddle: {
        whereRu: 'в сундуках данжей, деревень и бастионов или при торговле с жителем-кожевником',
        structureCmd: 'найди деревню',
    },
};

export function getLootSourceHint(itemId) {
    if (!itemId) return null;
    const clean = String(itemId).replace(/^minecraft:/, '');
    return LOOT_SOURCE_HINTS[clean] || null;
}

const STOPWORDS = new Set([
    'мне', 'нам', 'меня', 'мной', 'свой', 'свою', 'свое', 'свои', 'твой', 'твою',
    'в', 'во', 'на', 'из', 'к', 'ко', 'у', 'за', 'по', 'от', 'до', 'со', 'с', 'и', 'а', 'но',
    'типо', 'типа', 'вроде', 'например', 'примеру',
    'руку', 'руки', 'руках', 'руке', 'левую', 'левой', 'правую', 'правой', 'вторую', 'второй', 'быстро', 'аккуратно', 'срочно',
    'пожалуйста', 'пж', 'штук', 'штуки', 'штука', 'шт', 'блоков', 'блока', 'блок',
    'принеси', 'скинь', 'скидывай', 'отдай', 'выкинь', 'кинь', 'передай', 'дай',
]);

export function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, (_, i) => i);
    for (let j = 1; j <= n; j++) {
        let prev = dp[0];
        dp[0] = j;
        for (let i = 1; i <= m; i++) {
            const temp = dp[i];
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
            prev = temp;
        }
    }
    return dp[m];
}

function cleanToken(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}_:\s-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function findPrefix(word, table) {
    for (const [prefix, target] of table) {
        if (word.startsWith(prefix)) return target;
    }
    // Морфологический стемминг (Snowball Porter): ловит любые склонения, роды и падежи ("деревьями", "алмазными", "эндерменами")
    const wStem = word.length >= 4 ? stemRu(word) : word;
    if (wStem && wStem !== word && wStem.length >= 3) {
        for (const [prefix, target] of table) {
            if (wStem.startsWith(prefix) || (prefix.length >= 4 && stemRu(prefix) === wStem)) {
                return target;
            }
        }
    }
    // Допуск опечаток + перестановки букв (Damerau-Levenshtein: "алмзаы" -> "алмаз", "эндемрен" -> "эндермен", "тапор" -> "топор")
    if (word.length >= 4) {
        let bestTarget = null;
        let bestDist = Infinity;
        for (const [prefix, target] of table) {
            if (prefix.length < 3) continue;
            const slice = word.slice(0, Math.min(word.length, prefix.length + 1));
            const sliceExact = word.slice(0, Math.min(word.length, prefix.length));
            const dist = Math.min(damerauLevenshtein(sliceExact, prefix), damerauLevenshtein(slice, prefix));
            const maxAllowed = prefix.length >= 5 ? 1 : (word.length <= 5 ? 1 : 0);
            if (dist <= maxAllowed && dist < bestDist) {
                bestDist = dist;
                bestTarget = target;
            }
        }
        if (bestTarget) return bestTarget;
    }
    return null;
}

/**
 * Преобразует русское/английское название блока или предмета в ванильный ID, семейство или категорию снаряжения.
 * Возвращает null, если предмет не распознан (НИКОГДА не возвращает кириллический мусор!).
 * @param {string} raw
 * @param {'mine'|'craft'|'give'|'equip'|'place'|'search'|'smelt'|'chest'} mode
 * @returns {string|null}
 */
export function resolveItemOrBlock(raw, mode = 'mine') {
    const cleaned = cleanToken(raw);
    if (!cleaned) return null;

    if (cleaned.startsWith('minecraft:')) {
        return cleaned.slice('minecraft:'.length);
    }
    if (/^[a-z0-9_]+$/.test(cleaned)) {
        if (RU_EXACT_ALIASES[cleaned]) {
            return specializeForMode(RU_EXACT_ALIASES[cleaned], mode);
        }
        return cleaned;
    }

    const words = cleaned
        .split(' ')
        .filter(w => w && !STOPWORDS.has(w) && !/^\d+$/.test(w));
    if (words.length === 0) return null;

    // Многословные станции и транспорт 1.21-26.3 (ДО шаблонов отделки!)
    if (words.some(w => w.startsWith('кузнеч')) && words.some(w => w.startsWith('стол'))) {
        return 'smithing_table';
    }
    if (words.some(w => w.startsWith('стол')) && words.some(w => w.startsWith('зачар'))) {
        return 'enchanting_table';
    }
    if (words.some(w => w.startsWith('варочн')) && words.some(w => w.startsWith('стойк'))) {
        return 'brewing_stand';
    }
    if (words.some(w => w.startsWith('лодк')) && words.some(w => w.startsWith('сундук'))) {
        return 'oak_chest_boat';
    }
    if (words.some(w => w.startsWith('эндер')) && words.some(w => w.startsWith('перл') || w.startsWith('жемчуг'))) {
        return 'ender_pearl';
    }
    if (words.length === 1) {
        if (/^незерк[ауиеой]?$/u.test(words[0])) return 'netherite_chestplate';
        if (/^алмазк[ауиеой]?$/u.test(words[0])) return 'diamond_chestplate';
        if (/^железк[ауиеой]?$/u.test(words[0])) return 'iron_chestplate';
    }

    // Кузнечные шаблоны: незеритовое улучшение и отделки брони
    const hasUpgradeWord = words.some(w => w.startsWith('улучш') || w.startsWith('апгрейд') || w === 'upgrade');
    const hasTrimWord = words.some(w => w.startsWith('отделк') || w.startsWith('шаблон') || w.startsWith('кузнеч') || w.startsWith('трим') || w === 'trim' || w === 'template');
    const hasNetheriteWord = words.some(w => w.startsWith('незерит') || w === 'netherite');
    let specificTrim = null;
    for (const w of words) {
        const foundTrim = findPrefix(w, ARMOR_TRIM_PREFIXES);
        if (foundTrim) {
            specificTrim = foundTrim;
            break;
        }
    }
    if ((hasUpgradeWord && (hasNetheriteWord || hasTrimWord || words.some(w => w.startsWith('брон')))) ||
        (hasTrimWord && hasNetheriteWord && !specificTrim)) {
        return 'netherite_upgrade_smithing_template';
    }
    if (hasTrimWord) {
        return specificTrim || 'armor_trim_smithing_template';
    }

    if (words.some(w => w.startsWith('командн')) && words.some(w => w.startsWith('блок'))) {
        return 'command_block';
    }
    if (words.some(w => w.startsWith('барьер') || w === 'barrier')) {
        return 'barrier';
    }
    if (words.some(w => w.startsWith('спавнер') || w === 'spawner')) {
        return 'spawner';
    }
    if (words.some(w => w.startsWith('ифрит') || w.startsWith('эфрит') || w.startsWith('стерж') || w.startsWith('огнен') || w.startsWith('огне'))) {
        if (words.some(w => w.startsWith('порош') || w.startsWith('пыл'))) return 'blaze_powder';
        return 'blaze_rod';
    }

    let material = null;
    let base = null;

    for (const w of words) {
        if (!material) {
            const mat = findPrefix(w, RU_MATERIAL_PREFIXES);
            if (mat && words.length > 1) {
                material = mat;
                continue;
            }
        }
        if (!base) {
            const found = findPrefix(w, RU_ITEM_PREFIXES);
            if (found) {
                base = found;
                continue;
            }
        }
        if (!material) {
            const mat = findPrefix(w, RU_MATERIAL_PREFIXES);
            if (mat) {
                material = mat;
            }
        }
    }

    const gearBases = ['pickaxe', 'axe', 'sword', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots'];

    if (material && base === 'apple' && material === 'golden') {
        return 'golden_apple';
    }
    if (material && base === 'ore') {
        if (material === 'iron') return 'iron_ore';
        if (material === 'golden') return 'gold_ore';
        if (material === 'diamond') return 'diamond_ore';
        if (material === 'copper') return 'copper_ore';
    }
    if (material && base === 'iron_ingot') {
        if (material === 'iron') return 'iron_ingot';
        if (material === 'golden') return 'gold_ingot';
        if (material === 'copper') return 'copper_ingot';
        if (material === 'netherite') return 'netherite_ingot';
    }
    if (material && gearBases.includes(base)) {
        return `${material}_${base}`;
    }

    // Если материал НЕ указан ("возьми меч", "скинь свой меч", "возьми кирку"):
    // для equip / give / chest оставляем категорию ('sword', 'pickaxe'...), чтобы выбрать ЛУЧШИЙ предмет из инвентаря!
    if (base && gearBases.includes(base)) {
        if (mode === 'craft') {
            return ['helmet', 'chestplate', 'leggings', 'boots'].includes(base)
                ? `iron_${base}`
                : `wooden_${base}`;
        }
        return base;
    }

    if (base) {
        return specializeForMode(base, mode);
    }

    // Если было одно слово-материал ("железо", "алмазы", "золото", "камень")
    if (material === 'iron') return specializeForMode('iron', mode);
    if (material === 'golden') return specializeForMode('gold', mode);
    if (material === 'diamond') return specializeForMode('diamond', mode);
    if (material === 'copper') return specializeForMode('copper', mode);
    if (material === 'wooden') return specializeForMode('log', mode);
    if (material === 'stone') return specializeForMode('stone', mode);
    if (material === 'netherite') {
        const allKnownNetheriteWords = words.every(w =>
            w.startsWith('незерит') || w.startsWith('слит') || w.startsWith('лом') || w.startsWith('облом') || w === 'netherite'
        );
        if (!allKnownNetheriteWords) return null;
        return (mode === 'mine' || mode === 'search') ? 'ancient_debris' : 'netherite_ingot';
    }

    // Неизвестное русское слово -> null (не ломаем craftRecipe кириллицей)
    return null;
}

function specializeForMode(base, mode) {
    if (base === 'iron') {
        if (mode === 'mine' || mode === 'search') return 'iron_ore';
        if (mode === 'smelt') return 'raw_iron';
        if (mode === 'give' || mode === 'chest') return 'iron';
        return 'iron_ingot';
    }
    if (base === 'gold') {
        if (mode === 'mine' || mode === 'search') return 'gold_ore';
        if (mode === 'smelt') return 'raw_gold';
        if (mode === 'give' || mode === 'chest') return 'gold';
        return 'gold_ingot';
    }
    if (base === 'copper') {
        if (mode === 'mine' || mode === 'search') return 'copper_ore';
        if (mode === 'smelt') return 'raw_copper';
        if (mode === 'give' || mode === 'chest') return 'copper';
        return 'copper_ingot';
    }
    if (base === 'diamond') {
        if (mode === 'mine' || mode === 'search') return 'diamond_ore';
        return 'diamond';
    }
    if (base === 'emerald') {
        if (mode === 'mine' || mode === 'search') return 'emerald_ore';
        return 'emerald';
    }
    if (base === 'lapis') {
        if (mode === 'mine' || mode === 'search') return 'lapis_ore';
        return 'lapis_lazuli';
    }
    if (base === 'redstone') {
        if (mode === 'mine' || mode === 'search') return 'redstone_ore';
        return 'redstone';
    }
    if (base === 'netherite') {
        if (mode === 'give' || mode === 'craft' || mode === 'chest') return 'netherite_ingot';
        return 'netherite_ingot';
    }
    if (base === 'coal_ore' && (mode === 'give' || mode === 'craft' || mode === 'chest')) {
        return 'coal';
    }
    if (base === 'log' && mode === 'craft') {
        return 'oak_planks';
    }
    if (base === 'stone' && mode === 'give') {
        return 'stone';
    }
    return base;
}

export function resolveMob(raw) {
    const cleaned = cleanToken(raw);
    if (!cleaned) return 'hostile';
    if (/^[a-z0-9_]+$/.test(cleaned)) {
        return RU_EXACT_ALIASES[cleaned] || cleaned;
    }
    for (const w of cleaned.split(' ')) {
        if (STOPWORDS.has(w)) continue;
        const mob = findPrefix(w, RU_MOB_PREFIXES);
        if (mob) return mob;
    }
    return null;
}

export function expandFamily(name) {
    return BLOCK_FAMILIES[name] || [name];
}

export function scoreGearItem(itemName) {
    const name = String(itemName || '').replace(/^minecraft:/, '');
    if (name === 'mace') return 100;
    if (name === 'trident') return 88;
    for (const [tier, score] of Object.entries(TIER_SCORE)) {
        if (name.startsWith(`${tier}_`)) return score;
    }
    return 10;
}

export function matchesGearCategory(category, itemName) {
    const name = String(itemName || '').replace(/^minecraft:/, '');
    switch (category) {
        case 'sword': return name.endsWith('_sword');
        case 'pickaxe': return name.endsWith('_pickaxe');
        case 'axe': return name.endsWith('_axe') && !name.endsWith('_pickaxe');
        case 'shovel': return name.endsWith('_shovel');
        case 'hoe': return name.endsWith('_hoe');
        case 'helmet': return name.endsWith('_helmet') || name === 'turtle_helmet';
        case 'chestplate': return name.endsWith('_chestplate') || name === 'elytra';
        case 'leggings': return name.endsWith('_leggings');
        case 'boots': return name.endsWith('_boots');
        case 'shield': return name === 'shield';
        case 'weapon':
            return name === 'mace' || name === 'trident' || name.endsWith('_sword') ||
                (name.endsWith('_axe') && !name.endsWith('_pickaxe'));
        case 'tool':
            return name.endsWith('_pickaxe') || name.endsWith('_axe') || name.endsWith('_shovel') || name.endsWith('_hoe');
        default:
            return false;
    }
}

export function matchesFamily(pattern, candidate) {
    const cleanCand = String(candidate || '').replace(/^minecraft:/, '');
    const cleanPat = String(pattern || '').replace(/^minecraft:/, '');
    if (!cleanPat || !cleanCand) return false;
    if (cleanCand === cleanPat) return true;
    if (matchesGearCategory(cleanPat, cleanCand)) return true;

    if (cleanPat === 'iron') return ['iron_ingot', 'raw_iron', 'iron_ore', 'deepslate_iron_ore', 'iron_block'].includes(cleanCand);
    if (cleanPat === 'gold') return ['gold_ingot', 'raw_gold', 'gold_ore', 'deepslate_gold_ore', 'gold_block'].includes(cleanCand);
    if (cleanPat === 'copper') return ['copper_ingot', 'raw_copper', 'copper_ore', 'deepslate_copper_ore', 'copper_block'].includes(cleanCand);
    if (cleanPat === 'coal') return ['coal', 'charcoal', 'coal_ore', 'deepslate_coal_ore'].includes(cleanCand);
    if (cleanPat === 'diamond') return ['diamond', 'diamond_ore', 'deepslate_diamond_ore', 'diamond_block'].includes(cleanCand);

    const members = BLOCK_FAMILIES[cleanPat];
    if (members && members.includes(cleanCand)) return true;
    if ((cleanPat === 'log' || cleanPat === 'wood') && (cleanCand.endsWith('_log') || cleanCand.endsWith('_stem') || cleanCand.endsWith('_wood'))) {
        return true;
    }
    if (cleanPat === 'ore' && (cleanCand.endsWith('_ore') || cleanCand.startsWith('raw_'))) return true;
    if (cleanPat === 'bed' && cleanCand.endsWith('_bed')) return true;
    if (cleanPat === 'planks' && cleanCand.endsWith('_planks')) return true;
    return false;
}

const RESOURCE_FAMILIES = new Set([
    'diamond', 'iron', 'gold', 'copper', 'coal', 'emerald', 'lapis', 'redstone', 'netherite',
]);

function isAnyGearItem(name) {
    return matchesGearCategory('weapon', name) ||
        matchesGearCategory('tool', name) ||
        matchesGearCategory('helmet', name) ||
        matchesGearCategory('chestplate', name) ||
        matchesGearCategory('leggings', name) ||
        matchesGearCategory('boots', name) ||
        String(name || '').endsWith('_horse_armor');
}

/**
 * Возвращает все подходящие предметы из инвентаря бота, отсортированные от лучшего тира к худшему.
 */
export function findMatchingInventoryItems(bot, targetOrCategory) {
    const items = bot?.inventory?.items?.() || [];
    if (!targetOrCategory || items.length === 0) return [];
    const exact = items.filter(i => i.name === targetOrCategory);
    if (exact.length > 0) return exact;

    const familyMatches = items.filter(i => matchesFamily(targetOrCategory, i.name));
    if (familyMatches.length > 0) {
        return familyMatches.sort((a, b) => scoreGearItem(b.name) - scoreGearItem(a.name) || b.count - a.count);
    }

    if (RESOURCE_FAMILIES.has(targetOrCategory)) {
        return [];
    }

    // Категории снаряжения матчатся только строго (иначе 'axe' ловило бы 'wooden_pickaxe' по подстроке!)
    if (GEAR_CATEGORIES.has(targetOrCategory)) return [];
    const isGearQuery = isAnyGearItem(targetOrCategory);
    return items
        .filter(i => i.name.includes(targetOrCategory) && (isGearQuery || !isAnyGearItem(i.name)))
        .sort((a, b) => scoreGearItem(b.name) - scoreGearItem(a.name) || b.count - a.count);
}

export function findBestInventoryItem(bot, targetOrCategory) {
    return findMatchingInventoryItems(bot, targetOrCategory)[0] || null;
}

/**
 * Какие предметы реально выпадают при добыче указанного блока/руды/семейства.
 */
export function getDropCandidatesForBlock(blockOrFamily) {
    const b = String(blockOrFamily || '').replace(/^minecraft:/, '');
    if (b === 'iron_ore' || b === 'deepslate_iron_ore' || b === 'iron') {
        return ['raw_iron', 'iron_ingot', 'iron_ore', 'deepslate_iron_ore'];
    }
    if (b === 'gold_ore' || b === 'deepslate_gold_ore' || b === 'gold') {
        return ['raw_gold', 'gold_ingot', 'gold_ore', 'deepslate_gold_ore'];
    }
    if (b === 'copper_ore' || b === 'deepslate_copper_ore' || b === 'copper') {
        return ['raw_copper', 'copper_ingot', 'copper_ore', 'deepslate_copper_ore'];
    }
    if (b === 'diamond_ore' || b === 'deepslate_diamond_ore') {
        return ['diamond', 'diamond_ore', 'deepslate_diamond_ore'];
    }
    if (b === 'coal_ore' || b === 'deepslate_coal_ore') {
        return ['coal', 'coal_ore', 'deepslate_coal_ore'];
    }
    if (b === 'emerald_ore' || b === 'deepslate_emerald_ore') {
        return ['emerald', 'emerald_ore', 'deepslate_emerald_ore'];
    }
    if (b === 'ancient_debris' || b === 'netherite_scrap') {
        return ['ancient_debris', 'netherite_scrap', 'netherite_ingot'];
    }
    if (b === 'nether_quartz_ore') {
        return ['quartz', 'nether_quartz_ore'];
    }
    if (b === 'nether_gold_ore') {
        return ['gold_nugget', 'raw_gold', 'gold_ingot', 'nether_gold_ore'];
    }
    if (b === 'lapis_ore' || b === 'deepslate_lapis_ore') {
        return ['lapis_lazuli', 'lapis_ore', 'deepslate_lapis_ore'];
    }
    if (b === 'redstone_ore' || b === 'deepslate_redstone_ore') {
        return ['redstone', 'redstone_ore', 'deepslate_redstone_ore'];
    }
    if (b === 'stone') {
        return ['cobblestone', 'stone', 'cobbled_deepslate', 'deepslate'];
    }
    if (b === 'deepslate') {
        return ['cobbled_deepslate', 'deepslate'];
    }
    if (b === 'log' || b === 'wood' || b.endsWith('_log') || b.endsWith('_stem')) {
        return b === 'log' || b === 'wood' ? BLOCK_FAMILIES.log : [b, ...BLOCK_FAMILIES.log];
    }
    return [b, ...expandFamily(b)];
}

/**
 * Выбирает ближайший реальный блок в мире для семейства (например oak_log / birch_log / deepslate_diamond_ore).
 */
export function resolveBlockFamilyInWorld(bot, blockOrFamily, maxDistance = 64) {
    const candidates = expandFamily(blockOrFamily);
    if (!bot || typeof bot.findBlock !== 'function' || !bot.registry?.blocksByName) {
        return candidates[0];
    }
    const ids = candidates
        .map(name => bot.registry.blocksByName[name]?.id)
        .filter(id => id != null);
    if (ids.length === 0) return candidates[0];
    const found = bot.findBlock({ matching: ids, maxDistance });
    if (found?.name) return found.name;
    return candidates[0];
}
