"""Data factories, defaults, and helper utilities for the D&D Tabletop app."""

from __future__ import annotations

import copy
import time
import uuid
from typing import Any

PLAYER_COLORS = [
    "#2563eb",  # Royal Blue
    "#0d9488",  # Teal
    "#d97706",  # Amber Gold
    "#16a34a",  # Forest Green
    "#0284c7",  # Sky Blue
    "#c2410c",  # Burnt Sienna
    "#4f46e5",  # Indigo
    "#059669",  # Emerald
    "#b45309",  # Ochre
    "#0369a1",  # Deep Cerulean
]

TOKEN_SIZE_SCALES: dict[str, float] = {
    "tiny": 0.55,
    "small": 0.85,
    "medium": 1.0,
    "large": 2.0,
    "huge": 3.0,
    "gargantuan": 4.0,
}

SKILL_LIST: list[tuple[str, str, str]] = [
    ("acrobatics", "Acrobatics", "dex"),
    ("animal_handling", "Animal Handling", "wis"),
    ("arcana", "Arcana", "int"),
    ("athletics", "Athletics", "str"),
    ("deception", "Deception", "cha"),
    ("history", "History", "int"),
    ("insight", "Insight", "wis"),
    ("intimidation", "Intimidation", "cha"),
    ("investigation", "Investigation", "int"),
    ("medicine", "Medicine", "wis"),
    ("nature", "Nature", "int"),
    ("perception", "Perception", "wis"),
    ("performance", "Performance", "cha"),
    ("persuasion", "Persuasion", "cha"),
    ("religion", "Religion", "int"),
    ("sleight_of_hand", "Sleight of Hand", "dex"),
    ("stealth", "Stealth", "dex"),
    ("survival", "Survival", "wis"),
]

CONDITIONS = [
    "On Fire",
    "Frozen",
    "Poisoned",
    "Bleeding",
    "Blinded",
    "Charmed",
    "Concentrating",
    "Deafened",
    "Exhausted",
    "Frightened",
    "Grappled",
    "Incapacitated",
    "Invisible",
    "Paralyzed",
    "Petrified",
    "Prone",
    "Restrained",
    "Stunned",
    "Unconscious",
    "Blessed",
    "Hasted",
    "Cursed",
    "Slowed",
]


def new_id(prefix: str = "") -> str:
    raw = uuid.uuid4().hex[:10]
    return f"{prefix}_{raw}" if prefix else raw


def now_ts() -> float:
    return round(time.time(), 3)


def default_settings(dm_pin: str = "1234") -> dict[str, Any]:
    return {
        "campaign_name": "Tabletop Campaign",
        "dm_pin": dm_pin,
        "max_players": 10,
        "map_visible_to_players": True,
        "freeze_all_tokens": False,
        "master_control_active": False,
        "enemy_hp_visibility": "status",  # "hidden" | "status" | "exact"
        "show_enemy_names": True,
        "allow_player_trading": True,
        "allow_players_view_other_sheets": True,
        "allow_active_player_next_turn": True,
        "allow_player_big_map_view": True,
        "initiative_enabled": False,
    }


def default_permissions() -> dict[str, Any]:
    return {
        "can_move_own_token": True,
        "can_move_other_tokens": False,
        "controlled_token_ids": [],
        "can_edit_sheet": True,
        "can_view_other_sheets": True,
        "can_access_shared_inventory": True,
        "can_add_to_shared": True,
        "can_take_from_shared": True,
        "can_trade": True,
    }


def default_character_sheet(character_name: str = "New Adventurer", player_name: str = "") -> dict[str, Any]:
    abilities = {}
    for key in ("str", "dex", "con", "int", "wis", "cha"):
        abilities[key] = {
            "score": 10,
            "mod_override": None,
            "save_prof": False,
            "save_override": None,
        }

    skills = {}
    for key, _label, _ab in SKILL_LIST:
        skills[key] = {
            "prof": 0,  # 0=none, 1=proficient, 2=expertise
            "override": None,
        }

    slots = {}
    for lvl in range(1, 10):
        slots[str(lvl)] = {
            "max": 2 if lvl == 1 else 0,
            "used": 0,
        }

    return {
        "character_name": character_name,
        "player_name": player_name,
        "class_name": "Adventurer",
        "race": "Human",
        "level": 1,
        "background": "",
        "alignment": "",
        "xp": 0,
        "hp": 20,
        "max_hp": 20,
        "temp_hp": 0,
        "ac": 12,
        "initiative_bonus": 0,
        "speed": "30 ft",
        "proficiency_bonus": 2,
        "hit_dice": "1d8",
        "inspiration": False,
        "death_saves": {"successes": 0, "failures": 0},
        "conditions": [],
        "abilities": abilities,
        "skills": skills,
        "spellcasting": {
            "ability": "int",
            "save_dc": "",
            "attack_bonus": "",
            "slots": slots,
            "spells": [],
        },
        "attacks": [
            {
                "id": new_id("atk"),
                "name": "Dagger / Weapon",
                "bonus": "+2",
                "damage": "1d4 piercing",
                "notes": "",
            }
        ],
        "features": "",
        "proficiencies": "",
        "notes": "",
        "currency": {"cp": 0, "sp": 0, "ep": 0, "gp": 15, "pp": 0},
        "inventory": [
            {
                "id": new_id("itm"),
                "name": "Adventurer's Pack",
                "qty": 1,
                "weight": 10.0,
                "category": "Gear",
                "rarity": "Common",
                "description": "Backpack, bedroll, rations, torches, and rope.",
                "unidentified": False,
            },
            {
                "id": new_id("itm"),
                "name": "Potion of Healing",
                "qty": 1,
                "weight": 0.5,
                "category": "Consumable",
                "rarity": "Common",
                "description": "Regain 2d4 + 2 HP when consumed.",
                "unidentified": False,
            },
        ],
    }


def default_shared_inventories() -> list[dict[str, Any]]:
    return [
        {
            "id": "bag_of_holding",
            "name": "Bag of Holding",
            "description": "Shared party extradimensional satchel (holds up to 500 lbs).",
            "max_weight": 500.0,
            "visible_to_players": True,
            "locked": False,
            "items": [
                {
                    "id": new_id("itm"),
                    "name": "Hempen Rope (50 ft)",
                    "qty": 2,
                    "weight": 10.0,
                    "category": "Gear",
                    "rarity": "Common",
                    "description": "Sturdy climbing rope.",
                    "unidentified": False,
                    "hidden": False,
                },
                {
                    "id": new_id("itm"),
                    "name": "Torch",
                    "qty": 10,
                    "weight": 1.0,
                    "category": "Gear",
                    "rarity": "Common",
                    "description": "Burns for 1 hour, providing bright light in a 20-foot radius.",
                    "unidentified": False,
                    "hidden": False,
                },
            ],
        }
    ]


def default_initiative() -> dict[str, Any]:
    return {
        "round": 1,
        "active_index": 0,
        "entries": [],
    }


def make_starter_map() -> dict[str, Any]:
    return {
        "id": "map_starter",
        "name": "Crossroads Tavern & Courtyard",
        "image_url": "/static/assets/default-tavern-map.png",
        "width": 1344,
        "height": 756,
        "grid_enabled": True,
        "grid_size": 64,
        "grid_offset_x": 0,
        "grid_offset_y": 0,
        "grid_opacity": 0.22,
        "snap_to_grid": True,
        "fog_enabled": False,
        "fog_default_hidden": True,
        "fog_strokes": [],
        "exploration_mode": False,
        "zones": [
            {"id": "zn_tavern", "name": "Tavern Interior", "x": 110, "y": 75, "w": 575, "h": 595, "revealed": True, "notes": "Warm common room and bar."},
            {"id": "zn_court", "name": "Courtyard & Well", "x": 685, "y": 140, "w": 360, "h": 530, "revealed": True, "notes": "Cobblestone yard and supply wagon."},
            {"id": "zn_road", "name": "East Road Ambush", "x": 1045, "y": 60, "w": 270, "h": 635, "revealed": False, "notes": "Hidden enemies waiting along the forest trail."},
        ],
    }


def make_dungeon_map() -> dict[str, Any]:
    return {
        "id": "map_dungeon",
        "name": "Chasm Bridge Dungeon",
        "image_url": "/static/assets/default-dungeon-map.png",
        "width": 1344,
        "height": 756,
        "grid_enabled": True,
        "grid_size": 64,
        "grid_offset_x": 0,
        "grid_offset_y": 0,
        "grid_opacity": 0.22,
        "snap_to_grid": True,
        "fog_enabled": False,
        "fog_default_hidden": True,
        "fog_strokes": [],
        "exploration_mode": True,
        "zones": [
            {"id": "zn_south", "name": "South Entry Gallery", "x": 40, "y": 460, "w": 1264, "h": 260, "revealed": True, "notes": "Party enters through the south iron gate."},
            {"id": "zn_bridge", "name": "Chasm Stone Bridge", "x": 540, "y": 210, "w": 265, "h": 275, "revealed": False, "notes": "Narrow bridge over the misty abyss."},
            {"id": "zn_north", "name": "North Sanctum & Chests", "x": 40, "y": 35, "w": 1264, "h": 240, "revealed": False, "notes": "Guarded treasure alcoves."},
        ],
    }


def default_enemy_templates() -> list[dict[str, Any]]:
    return [
        {"id": "et_goblin", "name": "Goblin Scout", "size": "small", "hp": 12, "ac": 15, "speed": "30 ft", "notes": "Nimble Escape (Bonus Disengage/Hide). Scimitar +4 (1d6+2).", "color": "#dc2626"},
        {"id": "et_skeleton", "name": "Skeleton Warrior", "size": "medium", "hp": 15, "ac": 13, "speed": "30 ft", "notes": "Vulnerable to Bludgeoning. Shortsword +4 (1d6+2).", "color": "#dc2626"},
        {"id": "et_bandit", "name": "Bandit Captain", "size": "medium", "hp": 52, "ac": 15, "speed": "30 ft", "notes": "Multiattack (3x). Parry reaction (+2 AC).", "color": "#dc2626"},
        {"id": "et_wolf", "name": "Dire Wolf", "size": "large", "hp": 37, "ac": 14, "speed": "50 ft", "notes": "Pack Tactics. Bite +5 (2d6+3, DC 13 STR or prone).", "color": "#dc2626"},
        {"id": "et_orc", "name": "Orc War Chief", "size": "medium", "hp": 85, "ac": 16, "speed": "30 ft", "notes": "Aggressive (Bonus dash toward foe). Greataxe +6 (1d12+4).", "color": "#dc2626"},
        {"id": "et_owlbear", "name": "Owlbear", "size": "large", "hp": 59, "ac": 13, "speed": "40 ft", "notes": "Multiattack: Beak +7 (1d10+5) & Claws +7 (2d8+5).", "color": "#dc2626"},
        {"id": "et_giant", "name": "Hill Giant", "size": "huge", "hp": 105, "ac": 13, "speed": "40 ft", "notes": "Greatclub +8 (3d8+5). Rock throw 60/240ft.", "color": "#dc2626"},
        {"id": "et_dragon", "name": "Young Red Dragon", "size": "large", "hp": 178, "ac": 18, "speed": "40 ft / Fly 80 ft", "notes": "Fire Breath (30ft cone, 16d6 fire, DC 17 DEX).", "color": "#dc2626"},
    ]


def default_item_templates() -> list[dict[str, Any]]:
    return [
        {"id": "it_heal", "name": "Potion of Healing", "weight": 0.5, "category": "Consumable", "rarity": "Common", "description": "Regain 2d4 + 2 HP when consumed.", "unidentified": False},
        {"id": "it_gheal", "name": "Potion of Greater Healing", "weight": 0.5, "category": "Consumable", "rarity": "Uncommon", "description": "Regain 4d4 + 4 HP when consumed.", "unidentified": False},
        {"id": "it_sword1", "name": "+1 Longsword", "weight": 3.0, "category": "Weapon", "rarity": "Uncommon", "description": "+1 to attack and damage rolls (1d8 slashing, versatile 1d10).", "unidentified": False},
        {"id": "it_cloak", "name": "Cloak of Protection", "weight": 1.0, "category": "Magic Item", "rarity": "Uncommon", "description": "+1 bonus to AC and all saving throws (attunement).", "unidentified": False},
        {"id": "it_ring_fire", "name": "Ring of Fire Resistance", "weight": 0.1, "category": "Magic Item", "rarity": "Rare", "description": "Grants resistance to fire damage while worn.", "unidentified": True},
        {"id": "it_scroll_fb", "name": "Spell Scroll: Fireball", "weight": 0.1, "category": "Consumable", "rarity": "Uncommon", "description": "Cast Fireball (3rd level, 8d6 fire, DC 15 DEX).", "unidentified": False},
        {"id": "it_gold_pouch", "name": "Heavy Gold Pouch (100 gp)", "weight": 2.0, "category": "Treasure", "rarity": "Common", "description": "A leather pouch clinking with 100 gold pieces.", "unidentified": False},
    ]


def default_saved_rooms() -> list[dict[str, Any]]:
    return [
        {
            "id": "room_bridge_ambush",
            "name": "Chasm Bridge Ambush",
            "description": "Pre-built dungeon encounter with skeletons guarding the bridge and two loot chests in the north sanctum.",
            "image_url": "/static/assets/default-dungeon-map.png",
            "width": 1344,
            "height": 756,
            "grid_size": 64,
            "tokens": [
                {"id": "rt_1", "name": "Skeleton Guard 1", "faction": "enemy", "size": "medium", "x": 608, "y": 288, "hp": 15, "max_hp": 15, "hidden": False, "color": "#dc2626", "notes": "Blocks the bridge."},
                {"id": "rt_2", "name": "Skeleton Guard 2", "faction": "enemy", "size": "medium", "x": 736, "y": 288, "hp": 15, "max_hp": 15, "hidden": False, "color": "#dc2626", "notes": "Blocks the bridge."},
                {"id": "rt_3", "name": "Orc War Chief", "faction": "enemy", "size": "large", "x": 672, "y": 160, "hp": 85, "max_hp": 85, "hidden": True, "color": "#dc2626", "notes": "Hidden boss behind the north gate."},
            ],
            "chests": [
                {
                    "id": "rc_1",
                    "name": "Ironbound Treasure Chest",
                    "kind": "chest",
                    "x": 160,
                    "y": 136,
                    "locked": True,
                    "opened": False,
                    "hidden": False,
                    "notes": "DC 14 Thieves' Tools to unlock.",
                    "items": [
                        {"id": new_id("itm"), "name": "Potion of Greater Healing", "qty": 2, "weight": 0.5, "category": "Consumable", "rarity": "Uncommon", "description": "Regain 4d4 + 4 HP.", "unidentified": False},
                        {"id": new_id("itm"), "name": "Cloak of Protection", "qty": 1, "weight": 1.0, "category": "Magic Item", "rarity": "Uncommon", "description": "+1 AC and saving throws.", "unidentified": True},
                    ],
                },
                {
                    "id": "rc_2",
                    "name": "Alcove Supply Chest",
                    "kind": "chest",
                    "x": 1184,
                    "y": 136,
                    "locked": False,
                    "opened": False,
                    "hidden": False,
                    "notes": "Unlocked dungeon stash.",
                    "items": [
                        {"id": new_id("itm"), "name": "Heavy Gold Pouch (100 gp)", "qty": 1, "weight": 2.0, "category": "Treasure", "rarity": "Common", "description": "100 gold pieces.", "unidentified": False},
                    ],
                },
            ],
        },
        {
            "id": "room_tavern_brawl",
            "name": "Tavern Courtyard Raid",
            "description": "Bandits and a Dire Wolf attacking the crossroads tavern supply wagon.",
            "image_url": "/static/assets/default-tavern-map.png",
            "width": 1344,
            "height": 756,
            "grid_size": 64,
            "tokens": [
                {"id": "rt_4", "name": "Bandit Captain", "faction": "enemy", "size": "medium", "x": 960, "y": 352, "hp": 52, "max_hp": 52, "hidden": False, "color": "#dc2626", "notes": "Leads the raid."},
                {"id": "rt_5", "name": "Dire Wolf", "faction": "enemy", "size": "large", "x": 1056, "y": 480, "hp": 37, "max_hp": 37, "hidden": False, "color": "#dc2626", "notes": ""},
                {"id": "rt_6", "name": "Captain Rowan", "faction": "ally", "size": "medium", "x": 736, "y": 480, "hp": 36, "max_hp": 36, "hidden": False, "color": "#2563eb", "notes": "Defends the wagon."},
            ],
            "chests": [
                {
                    "id": "rc_3",
                    "name": "Merchant Strongbox",
                    "kind": "chest",
                    "x": 832,
                    "y": 608,
                    "locked": False,
                    "opened": False,
                    "hidden": False,
                    "notes": "Hidden inside the supply wagon.",
                    "items": [
                        {"id": new_id("itm"), "name": "Potion of Healing", "qty": 3, "weight": 0.5, "category": "Consumable", "rarity": "Common", "description": "Regain 2d4 + 2 HP.", "unidentified": False},
                        {"id": new_id("itm"), "name": "+1 Longsword", "qty": 1, "weight": 3.0, "category": "Weapon", "rarity": "Uncommon", "description": "+1 attack and damage.", "unidentified": False},
                    ],
                },
            ],
        },
    ]


def default_starter_chests() -> list[dict[str, Any]]:
    return [
        {
            "id": "chest_wagon",
            "map_id": "map_starter",
            "name": "Wagon Supply Chest",
            "kind": "chest",
            "x": 832,
            "y": 608,
            "locked": False,
            "opened": False,
            "hidden": False,
            "notes": "Stashed inside the courtyard supply wagon.",
            "items": [
                {"id": new_id("itm"), "name": "Potion of Healing", "qty": 2, "weight": 0.5, "category": "Consumable", "rarity": "Common", "description": "Regain 2d4 + 2 HP.", "unidentified": False},
                {"id": new_id("itm"), "name": "Spell Scroll: Fireball", "qty": 1, "weight": 0.1, "category": "Consumable", "rarity": "Uncommon", "description": "Cast Fireball (8d6 fire, DC 15 DEX).", "unidentified": False},
            ],
        },
        {
            "id": "chest_dungeon_vault",
            "map_id": "map_dungeon",
            "name": "Sanctum Relic Chest",
            "kind": "chest",
            "x": 160,
            "y": 136,
            "locked": True,
            "opened": False,
            "hidden": False,
            "notes": "Inside the North Sanctum (hidden until that room is opened).",
            "items": [
                {"id": new_id("itm"), "name": "Ring of Fire Resistance", "qty": 1, "weight": 0.1, "category": "Magic Item", "rarity": "Rare", "description": "Resistance to fire damage.", "unidentified": True},
                {"id": new_id("itm"), "name": "Heavy Gold Pouch (100 gp)", "qty": 1, "weight": 2.0, "category": "Treasure", "rarity": "Common", "description": "100 gold pieces.", "unidentified": False},
            ],
        },
    ]


def build_demo_players_and_tokens() -> dict[str, Any]:
    """Create 4 complete demo characters, varied enemy/ally tokens, rich Bag of Holding, and sample rolls."""
    specs = [
        {
            "pid": "plr_demo_lyra",
            "name": "Alice",
            "color": PLAYER_COLORS[0],
            "char": "Lyra Dawnstrider",
            "cls": "Evocation Wizard",
            "race": "High Elf",
            "level": 5,
            "hp": 32,
            "max_hp": 32,
            "temp_hp": 5,
            "ac": 15,
            "init": 3,
            "speed": "30 ft",
            "prof": 3,
            "hit_dice": "5d6",
            "scores": {"str": 8, "dex": 16, "con": 14, "int": 18, "wis": 12, "cha": 10},
            "saves": ["int", "wis"],
            "skills": {"arcana": 1, "investigation": 1, "perception": 1, "history": 1},
            "sc_ab": "int",
            "save_dc": "15",
            "spell_atk": "+7",
            "slots": {"1": (4, 1), "2": (3, 0), "3": (2, 0)},
            "spells": [
                {"id": "sp_fb", "name": "Fireball", "level": 3, "prepared": True, "notes": "8d6 fire, 20ft sphere, DEX 15"},
                {"id": "sp_ms", "name": "Misty Step", "level": 2, "prepared": True, "notes": "Bonus action, teleport 30ft"},
                {"id": "sp_sh", "name": "Shield", "level": 1, "prepared": True, "notes": "Reaction, +5 AC until next turn"},
                {"id": "sp_mm", "name": "Magic Missile", "level": 1, "prepared": True, "notes": "3 darts, 1d4+1 force each"},
                {"id": "sp_fb2", "name": "Fire Bolt", "level": 0, "prepared": True, "notes": "2d10 fire, 120ft"},
            ],
            "attacks": [
                {"id": "atk_l1", "name": "Fire Bolt", "bonus": "+7", "damage": "2d10 fire", "notes": "120 ft"},
                {"id": "atk_l2", "name": "Quarterstaff", "bonus": "+2", "damage": "1d6-1 bludgeoning", "notes": ""},
            ],
            "features": "Darkvision 60ft, Arcane Recovery, Sculpt Spells, Fey Ancestry.",
            "items": [
                {"id": new_id("itm"), "name": "Arcane Spellbook", "qty": 1, "weight": 3.0, "category": "Gear", "rarity": "Common", "description": "Leather-bound tome containing prepared spells.", "unidentified": False},
                {"id": new_id("itm"), "name": "Wand of Magic Detection", "qty": 1, "weight": 1.0, "category": "Magic Item", "rarity": "Uncommon", "description": "3 charges; expend 1 to cast Detect Magic.", "unidentified": False},
            ],
            "pos": (416, 224),
        },
        {
            "pid": "plr_demo_bram",
            "name": "Bob",
            "color": PLAYER_COLORS[2],
            "char": "Bram Ironforge",
            "cls": "Battle Master Fighter",
            "race": "Mountain Dwarf",
            "level": 5,
            "hp": 48,
            "max_hp": 52,
            "temp_hp": 8,
            "ac": 18,
            "init": 1,
            "speed": "25 ft",
            "prof": 3,
            "hit_dice": "5d10",
            "scores": {"str": 18, "dex": 12, "con": 16, "int": 10, "wis": 13, "cha": 9},
            "saves": ["str", "con"],
            "skills": {"athletics": 1, "intimidation": 1, "perception": 1},
            "sc_ab": "wis",
            "save_dc": "",
            "spell_atk": "",
            "slots": {},
            "spells": [],
            "attacks": [
                {"id": "atk_b1", "name": "Warhammer", "bonus": "+7", "damage": "1d8+4 bludgeoning", "notes": "Extra Attack (2x)"},
                {"id": "atk_b2", "name": "Handaxe (Thrown)", "bonus": "+7", "damage": "1d6+4 slashing", "notes": "20/60 ft"},
            ],
            "features": "Second Wind (1d10+5), Action Surge, Extra Attack, Superiority Dice (4d8).",
            "items": [
                {"id": new_id("itm"), "name": "Dwarven Chain Mail", "qty": 1, "weight": 55.0, "category": "Armor", "rarity": "Common", "description": "AC 16 heavy armor.", "unidentified": False},
                {"id": new_id("itm"), "name": "Potion of Healing", "qty": 2, "weight": 0.5, "category": "Consumable", "rarity": "Common", "description": "Regain 2d4 + 2 HP.", "unidentified": False},
            ],
            "pos": (672, 352),
        },
        {
            "pid": "plr_demo_kael",
            "name": "Sam",
            "color": PLAYER_COLORS[1],
            "char": "Kael Ashwhisper",
            "cls": "Assassin Rogue",
            "race": "Tiefling",
            "level": 5,
            "hp": 38,
            "max_hp": 38,
            "temp_hp": 0,
            "ac": 16,
            "init": 4,
            "speed": "30 ft",
            "prof": 3,
            "hit_dice": "5d8",
            "scores": {"str": 10, "dex": 18, "con": 14, "int": 12, "wis": 12, "cha": 14},
            "saves": ["dex", "int"],
            "skills": {"stealth": 2, "sleight_of_hand": 2, "acrobatics": 1, "perception": 1, "deception": 1},
            "sc_ab": "cha",
            "save_dc": "",
            "spell_atk": "",
            "slots": {},
            "spells": [],
            "attacks": [
                {"id": "atk_k1", "name": "Rapier", "bonus": "+7", "damage": "1d8+4 piercing", "notes": "+3d6 Sneak Attack"},
                {"id": "atk_k2", "name": "Shortbow", "bonus": "+7", "damage": "1d6+4 piercing", "notes": "80/320 ft"},
            ],
            "features": "Sneak Attack (3d6), Cunning Action, Uncanny Dodge, Hellish Resistance.",
            "items": [
                {"id": new_id("itm"), "name": "Thieves' Tools", "qty": 1, "weight": 1.0, "category": "Gear", "rarity": "Common", "description": "Lockpicks and trap-disarming kit.", "unidentified": False},
                {"id": new_id("itm"), "name": "Smoke Bomb", "qty": 2, "weight": 0.5, "category": "Consumable", "rarity": "Uncommon", "description": "Creates a 15ft cloud of heavy smoke.", "unidentified": False},
            ],
            "pos": (544, 544),
        },
        {
            "pid": "plr_demo_sera",
            "name": "Maya",
            "color": PLAYER_COLORS[3],
            "char": "Sera Lightbringer",
            "cls": "Life Domain Cleric",
            "race": "Human",
            "level": 5,
            "hp": 41,
            "max_hp": 41,
            "temp_hp": 0,
            "ac": 17,
            "init": 0,
            "speed": "30 ft",
            "prof": 3,
            "hit_dice": "5d8",
            "scores": {"str": 14, "dex": 10, "con": 14, "int": 10, "wis": 18, "cha": 13},
            "saves": ["wis", "cha"],
            "skills": {"medicine": 1, "insight": 1, "religion": 1, "persuasion": 1},
            "sc_ab": "wis",
            "save_dc": "15",
            "spell_atk": "+7",
            "slots": {"1": (4, 0), "2": (3, 1), "3": (2, 0)},
            "spells": [
                {"id": "sp_sg", "name": "Spirit Guardians", "level": 3, "prepared": True, "notes": "3d8 radiant, 15ft aura"},
                {"id": "sp_cw", "name": "Cure Wounds", "level": 1, "prepared": True, "notes": "1d8+7 HP healed (Disciple of Life)"},
                {"id": "sp_gb", "name": "Guiding Bolt", "level": 1, "prepared": True, "notes": "4d6 radiant, grants Advantage"},
                {"id": "sp_sf", "name": "Sacred Flame", "level": 0, "prepared": True, "notes": "2d8 radiant, DEX 15"},
            ],
            "attacks": [
                {"id": "atk_s1", "name": "Mace", "bonus": "+5", "damage": "1d6+2 bludgeoning", "notes": ""},
                {"id": "atk_s2", "name": "Guiding Bolt", "bonus": "+7", "damage": "4d6 radiant", "notes": "120 ft"},
            ],
            "features": "Disciple of Life, Channel Divinity: Preserve Life (25 HP), Destroy Undead.",
            "items": [
                {"id": new_id("itm"), "name": "Silver Holy Symbol", "qty": 1, "weight": 1.0, "category": "Gear", "rarity": "Common", "description": "Spellcasting focus.", "unidentified": False},
            ],
            "pos": (352, 416),
        },
    ]

    players: list[dict[str, Any]] = []
    tokens: list[dict[str, Any]] = []

    for sp in specs:
        sheet = default_character_sheet(character_name=sp["char"], player_name=sp["name"])
        sheet["class_name"] = sp["cls"]
        sheet["race"] = sp["race"]
        sheet["level"] = sp["level"]
        sheet["hp"] = sp["hp"]
        sheet["max_hp"] = sp["max_hp"]
        sheet["temp_hp"] = sp["temp_hp"]
        sheet["ac"] = sp["ac"]
        sheet["initiative_bonus"] = sp["init"]
        sheet["speed"] = sp["speed"]
        sheet["proficiency_bonus"] = sp["prof"]
        sheet["hit_dice"] = sp["hit_dice"]
        for ab_k, score in sp["scores"].items():
            sheet["abilities"][ab_k]["score"] = score
            sheet["abilities"][ab_k]["save_prof"] = ab_k in sp["saves"]
        for sk_k, lvl in sp["skills"].items():
            if sk_k in sheet["skills"]:
                sheet["skills"][sk_k]["prof"] = lvl
        sheet["spellcasting"]["ability"] = sp["sc_ab"]
        sheet["spellcasting"]["save_dc"] = sp["save_dc"]
        sheet["spellcasting"]["attack_bonus"] = sp["spell_atk"]
        for lvl_str in sheet["spellcasting"]["slots"]:
            sheet["spellcasting"]["slots"][lvl_str] = {"max": 0, "used": 0}
        for lvl_str, (mx, us) in sp["slots"].items():
            sheet["spellcasting"]["slots"][lvl_str] = {"max": mx, "used": us}
        sheet["spellcasting"]["spells"] = sp["spells"]
        sheet["attacks"] = sp["attacks"]
        sheet["features"] = sp["features"]
        sheet["inventory"] = sp["items"]
        sheet["currency"] = {"cp": 25, "sp": 40, "ep": 0, "gp": 85, "pp": 2}

        players.append(
            {
                "id": sp["pid"],
                "name": sp["name"],
                "color": sp["color"],
                "session_token": new_id("sess"),
                "permissions": default_permissions(),
                "sheet": sheet,
            }
        )

        # Place token on starter tavern map
        tokens.append(
            {
                "id": f"tok_{sp['pid']}",
                "map_id": "map_starter",
                "name": sp["char"],
                "faction": "player",
                "owner_player_id": sp["pid"],
                "size": "medium",
                "x": sp["pos"][0],
                "y": sp["pos"][1],
                "hp": sp["hp"],
                "max_hp": sp["max_hp"],
                "temp_hp": sp["temp_hp"],
                "hidden": False,
                "conditions": [],
                "color": sp["color"],
                "notes": "",
            }
        )

    # Add varied-size red enemies and a blue ally on the Tavern map
    tokens.extend(
        [
            {
                "id": "tok_demo_goblin_1",
                "map_id": "map_starter",
                "name": "Goblin Scout",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "medium",
                "x": 928,
                "y": 288,
                "hp": 14,
                "max_hp": 14,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Scouting the road north of the well.",
            },
            {
                "id": "tok_demo_wolf_1",
                "map_id": "map_starter",
                "name": "Dire Wolf",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "large",
                "x": 1024,
                "y": 448,
                "hp": 37,
                "max_hp": 37,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Pack tactics active near allies.",
            },
            {
                "id": "tok_demo_giant_1",
                "map_id": "map_starter",
                "name": "Hill Giant",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "huge",
                "x": 1152,
                "y": 352,
                "hp": 105,
                "max_hp": 105,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Carries a massive greatclub.",
            },
            {
                "id": "tok_demo_assassin",
                "map_id": "map_starter",
                "name": "Shadow Assassin",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "medium",
                "x": 800,
                "y": 160,
                "hp": 45,
                "max_hp": 45,
                "temp_hp": 0,
                "hidden": True,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Hidden ambush enemy — reveal when party crosses the courtyard.",
            },
            {
                "id": "tok_demo_ally",
                "map_id": "map_starter",
                "name": "Captain Rowan",
                "faction": "ally",
                "owner_player_id": None,
                "size": "medium",
                "x": 736,
                "y": 544,
                "hp": 36,
                "max_hp": 36,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#2563eb",
                "notes": "Friendly town guard captain defending the supply wagon.",
            },
        ]
    )

    shared_inventories = [
        {
            "id": "bag_of_holding",
            "name": "Bag of Holding",
            "description": "Shared party extradimensional satchel (holds up to 500 lbs).",
            "max_weight": 500.0,
            "visible_to_players": True,
            "locked": False,
            "items": [
                {
                    "id": new_id("itm"),
                    "name": "Potion of Greater Healing",
                    "qty": 3,
                    "weight": 0.5,
                    "category": "Consumable",
                    "rarity": "Uncommon",
                    "description": "Regain 4d4 + 4 HP when drunk.",
                    "unidentified": False,
                    "hidden": False,
                },
                {
                    "id": new_id("itm"),
                    "name": "+1 Longsword",
                    "qty": 1,
                    "weight": 3.0,
                    "category": "Weapon",
                    "rarity": "Uncommon",
                    "description": "+1 bonus to attack and damage rolls (1d8 slashing, versatile 1d10).",
                    "unidentified": False,
                    "hidden": False,
                },
                {
                    "id": new_id("itm"),
                    "name": "Cloak of Elvenkind",
                    "qty": 1,
                    "weight": 1.0,
                    "category": "Magic Item",
                    "rarity": "Uncommon",
                    "description": "Advantage on Stealth checks while hood is up.",
                    "unidentified": False,
                    "hidden": False,
                },
                {
                    "id": new_id("itm"),
                    "name": "Ornate Ruby Signet Ring",
                    "qty": 1,
                    "weight": 0.1,
                    "category": "Magic Item",
                    "rarity": "Rare",
                    "description": "Ring of Fire Resistance (currently masked as Unidentified for players).",
                    "unidentified": True,
                    "hidden": False,
                },
                {
                    "id": new_id("itm"),
                    "name": "Hempen Rope (50 ft)",
                    "qty": 2,
                    "weight": 10.0,
                    "category": "Gear",
                    "rarity": "Common",
                    "description": "Sturdy climbing rope.",
                    "unidentified": False,
                    "hidden": False,
                },
            ],
        }
    ]

    initiative = {
        "round": 1,
        "active_index": 0,
        "entries": [
            {"id": "ini_1", "name": "Kael Ashwhisper", "faction": "player", "player_id": "plr_demo_kael", "token_id": "tok_plr_demo_kael", "value": 21, "source": "digital", "hidden": False, "note": "Rolled d20 (17)+4 = 21"},
            {"id": "ini_2", "name": "Dire Wolf", "faction": "enemy", "player_id": None, "token_id": "tok_demo_wolf_1", "value": 16, "source": "digital", "hidden": False, "note": "Rolled d20 (14)+2 = 16"},
            {"id": "ini_3", "name": "Lyra Dawnstrider", "faction": "player", "player_id": "plr_demo_lyra", "token_id": "tok_plr_demo_lyra", "value": 15, "source": "physical", "hidden": False, "note": "Physical roll: 15"},
            {"id": "ini_4", "name": "Bram Ironforge", "faction": "player", "player_id": "plr_demo_bram", "token_id": "tok_plr_demo_bram", "value": 12, "source": "digital", "hidden": False, "note": "Rolled d20 (11)+1 = 12"},
            {"id": "ini_5", "name": "Hill Giant", "faction": "enemy", "player_id": None, "token_id": "tok_demo_giant_1", "value": 9, "source": "digital", "hidden": False, "note": "Rolled d20 (9) = 9"},
            {"id": "ini_6", "name": "Sera Lightbringer", "faction": "player", "player_id": "plr_demo_sera", "token_id": "tok_plr_demo_sera", "value": 8, "source": "physical", "hidden": False, "note": "Physical roll: 8"},
        ],
    }

    rolls = [
        {
            "id": new_id("rol"),
            "actor_name": "Kael Ashwhisper",
            "actor_role": "player",
            "label": "Stealth Check",
            "expression": "1d20+10",
            "result": 24,
            "details": "[14]+10",
            "source": "digital",
            "secret_dm": False,
            "timestamp": now_ts(),
        },
        {
            "id": new_id("rol"),
            "actor_name": "Lyra Dawnstrider",
            "actor_role": "player",
            "label": "Arcana Check",
            "expression": "Physical Dice",
            "result": 19,
            "details": "Physical dice roll",
            "source": "physical",
            "secret_dm": False,
            "timestamp": now_ts(),
        },
    ]

    return {
        "players": players,
        "tokens": tokens,
        "shared_inventories": shared_inventories,
        "initiative": initiative,
        "rolls": rolls,
    }


def clamp_basic_sheet_rules(sheet: dict[str, Any]) -> dict[str, Any]:
    """Enforce only the basic non-rulebook guardrails (no negative HP / temp HP / spell slot usage)."""
    s = copy.deepcopy(sheet)
    try:
        s["max_hp"] = max(1, int(s.get("max_hp", 1)))
    except (ValueError, TypeError):
        s["max_hp"] = 1
    try:
        s["hp"] = max(0, int(s.get("hp", 0)))
    except (ValueError, TypeError):
        s["hp"] = 0
    try:
        s["temp_hp"] = max(0, int(s.get("temp_hp", 0)))
    except (ValueError, TypeError):
        s["temp_hp"] = 0
    try:
        s["level"] = max(1, int(s.get("level", 1)))
    except (ValueError, TypeError):
        s["level"] = 1

    ds = s.get("death_saves") or {}
    s["death_saves"] = {
        "successes": max(0, min(3, int(ds.get("successes", 0) or 0))),
        "failures": max(0, min(3, int(ds.get("failures", 0) or 0))),
    }

    sc = s.get("spellcasting") or {}
    slots = sc.get("slots") or {}
    for lvl in range(1, 10):
        key = str(lvl)
        slot = slots.get(key) or {"max": 0, "used": 0}
        m = max(0, int(slot.get("max", 0) or 0))
        u = max(0, int(slot.get("used", 0) or 0))
        slots[key] = {"max": m, "used": u}
    sc["slots"] = slots
    s["spellcasting"] = sc

    cur = s.get("currency") or {}
    for coin in ("cp", "sp", "ep", "gp", "pp"):
        try:
            cur[coin] = max(0, int(cur.get(coin, 0) or 0))
        except (ValueError, TypeError):
            cur[coin] = 0
    s["currency"] = cur
    return s


def hp_status_label(hp: int, max_hp: int) -> str:
    if max_hp <= 0:
        return "Unknown"
    if hp <= 0:
        return "Defeated"
    ratio = hp / max_hp
    if ratio >= 0.99:
        return "Unharmed"
    if ratio > 0.5:
        return "Wounded"
    if ratio > 0.25:
        return "Bloodied"
    return "Critical"


def default_presaved_updates() -> list[dict[str, Any]]:
    """Pre-built DM upgrade packages that overwrite chosen stats while adding to inventory."""
    return [
        {
            "id": "upg_blessing_supply",
            "title": "Sanctuary Blessing & Supply Drop",
            "description": "Grants +10 Temp HP and adds potions & gold without replacing existing gear.",
            "target_player_id": None,
            "stat_overrides": {
                "temp_hp": 10,
            },
            "heal_to_max": False,
            "xp_add": 250,
            "add_items": [
                {
                    "name": "Potion of Greater Healing",
                    "qty": 2,
                    "weight": 0.5,
                    "category": "Consumable",
                    "rarity": "Uncommon",
                    "description": "Regain 4d4 + 4 hit points when drunk.",
                },
                {
                    "name": "Rations (1 day)",
                    "qty": 3,
                    "weight": 2.0,
                    "category": "Gear",
                    "rarity": "Common",
                    "description": "Trail rations packed by the tavern keeper.",
                },
            ],
            "add_currency": {"cp": 0, "sp": 0, "ep": 0, "gp": 50, "pp": 0},
            "add_spells": [],
            "add_conditions": [],
            "append_features": "",
            "append_notes": "Blessed at the Crossroads Sanctuary (+10 Temp HP).",
            "pushed_history": [],
            "created_at": now_ts(),
        },
        {
            "id": "upg_milestone_lvl6",
            "title": "Level 6 Milestone Upgrade",
            "description": "Overwrites Level to 6, bumps Max HP & Proficiency Bonus, and adds a Cloak of Protection to inventory.",
            "target_player_id": None,
            "stat_overrides": {
                "level": 6,
                "max_hp": 52,
                "proficiency_bonus": 3,
            },
            "heal_to_max": True,
            "xp_add": 0,
            "add_items": [
                {
                    "name": "Cloak of Protection",
                    "qty": 1,
                    "weight": 1.0,
                    "category": "Wondrous",
                    "rarity": "Uncommon",
                    "description": "+1 bonus to AC and saving throws while attuned.",
                },
            ],
            "add_currency": {"cp": 0, "sp": 0, "ep": 0, "gp": 100, "pp": 0},
            "add_spells": [
                {
                    "name": "Counterspell",
                    "level": 3,
                    "prepared": True,
                    "notes": "Reaction, 60 ft — interrupt a creature casting a spell.",
                }
            ],
            "add_conditions": [],
            "append_features": "Level 6 Milestone Feature unlocked.",
            "append_notes": "",
            "pushed_history": [],
            "created_at": now_ts(),
        },
    ]


def default_demo_threads(players: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Seed one DM whisper and one secret scout group thread for demo/testing."""
    if not players:
        return []
    p1 = players[0]
    threads: list[dict[str, Any]] = [
        {
            "id": "thr_dm_whisper_1",
            "title": f"Secret Whisper · {p1['sheet'].get('character_name') or p1['name']}",
            "kind": "dm",
            "member_player_ids": [p1["id"]],
            "reply_mode": "all_members",
            "reply_allowed_player_ids": [p1["id"]],
            "closed": False,
            "created_at": now_ts(),
            "updated_at": now_ts(),
            "messages": [
                {
                    "id": new_id("msg"),
                    "sender_role": "dm",
                    "sender_player_id": None,
                    "sender_name": "Dungeon Master",
                    "text": "Your passive Arcana tingles — the hearthstone in the tavern main hall hides a faint abjuration rune.",
                    "created_at": now_ts(),
                }
            ],
        }
    ]
    if len(players) >= 3:
        p3 = players[2]
        threads.append(
            {
                "id": "thr_dm_group_scouts",
                "title": "Scouts Ahead (Secret Group)",
                "kind": "group",
                "member_player_ids": [p1["id"], p3["id"]],
                "reply_mode": "selected",
                "reply_allowed_player_ids": [p3["id"]],
                "closed": False,
                "created_at": now_ts(),
                "updated_at": now_ts(),
                "messages": [
                    {
                        "id": new_id("msg"),
                        "sender_role": "dm",
                        "sender_player_id": None,
                        "sender_name": "Dungeon Master",
                        "text": "Only you two spot a cloaked figure slipping out the courtyard gate. Kael may reply with your scout action.",
                        "created_at": now_ts(),
                    }
                ],
            }
        )
    return threads

