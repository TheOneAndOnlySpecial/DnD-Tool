"""Data factories, defaults, and helper utilities for the D&D Tabletop app."""

from __future__ import annotations

import copy
import math
import re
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
        "pointer_mode_active": False,
        "enemy_hp_visibility": "status",  # "hidden" | "status" | "exact"
        "show_enemy_names": True,
        "allow_player_trading": True,
        "allow_players_view_other_sheets": True,
        "allow_active_player_next_turn": True,
        "allow_player_big_map_view": True,
        "auto_center_active_turn": True,
        "initiative_enabled": False,
    }


TOKEN_RING_PALETTE: list[str] = [
    "#ef4444",
    "#3b82f6",
    "#f59e0b",
    "#a855f7",
    "#10b981",
    "#ec4899",
    "#06b6d4",
    "#f97316",
]


def default_permissions() -> dict[str, Any]:
    return {
        "can_move_own_token": True,
        "can_move_other_tokens": False,
        "is_encounter_builder": False,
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
        "snap_to_grid": False,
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
        "snap_to_grid": False,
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
        {
            "id": "it_heal",
            "name": "Potion of Healing",
            "item_type": "potion",
            "weight": 0.5,
            "value_gp": 50.0,
            "category": "Consumable",
            "rarity": "Common",
            "description": "Regain 2d4 + 2 HP when consumed.",
            "unidentified": False,
            "props": {"effect_kind": "Healing", "effect_dice": "2d4+2", "action_type": "Action", "duration": "Instant", "uses": 1, "max_uses": 1},
        },
        {
            "id": "it_gheal",
            "name": "Potion of Greater Healing",
            "item_type": "potion",
            "weight": 0.5,
            "value_gp": 150.0,
            "category": "Consumable",
            "rarity": "Uncommon",
            "description": "Regain 4d4 + 4 HP when consumed.",
            "unidentified": False,
            "props": {"effect_kind": "Healing", "effect_dice": "4d4+4", "action_type": "Action", "duration": "Instant", "uses": 1, "max_uses": 1},
        },
        {
            "id": "it_sword1",
            "name": "+1 Longsword",
            "item_type": "sword",
            "weight": 3.0,
            "value_gp": 500.0,
            "category": "Weapon",
            "rarity": "Uncommon",
            "description": "+1 to attack and damage rolls (1d8 slashing, versatile 1d10).",
            "unidentified": False,
            "props": {"subtype": "Longsword", "damage_dice": "1d8", "damage_type": "slashing", "magic_bonus": 1, "versatile_dice": "1d10", "properties": ["Versatile", "Magical"]},
        },
        {
            "id": "it_cloak",
            "name": "Cloak of Protection",
            "item_type": "wondrous",
            "weight": 1.0,
            "value_gp": 400.0,
            "category": "Magic Item",
            "rarity": "Uncommon",
            "description": "+1 bonus to AC and all saving throws (attunement).",
            "unidentified": False,
            "props": {"slot": "Cloak / Back", "ac_bonus": 1, "save_bonus": 1, "requires_attunement": True},
        },
        {
            "id": "it_ring_fire",
            "name": "Ring of Fire Resistance",
            "item_type": "wondrous",
            "weight": 0.1,
            "value_gp": 1500.0,
            "category": "Magic Item",
            "rarity": "Rare",
            "description": "Grants resistance to fire damage while worn.",
            "unidentified": True,
            "props": {"slot": "Ring", "resistance": "Fire", "requires_attunement": True},
        },
        {
            "id": "it_scroll_fb",
            "name": "Spell Scroll: Fireball",
            "item_type": "scroll",
            "weight": 0.1,
            "value_gp": 250.0,
            "category": "Consumable",
            "rarity": "Uncommon",
            "description": "Cast Fireball (3rd level, 8d6 fire, DC 15 DEX).",
            "unidentified": False,
            "props": {"spell_name": "Fireball", "spell_level": 3, "save_dc": 15, "attack_bonus": "+7", "effect_dice": "8d6"},
        },
        {
            "id": "it_gold_pouch",
            "name": "Heavy Gold Pouch (100 gp)",
            "item_type": "treasure",
            "weight": 2.0,
            "value_gp": 100.0,
            "category": "Treasure",
            "rarity": "Common",
            "description": "A leather pouch clinking with 100 gold pieces.",
            "unidentified": False,
            "props": {"material": "Coin Pouch", "origin": "Dungeon Hoard"},
        },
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


# =============================================================================
# STRUCTURED TYPED ITEM SCHEMA & INTEGRATION HELPERS
# =============================================================================

ITEM_TYPE_TO_CATEGORY: dict[str, str] = {
    "sword": "Weapon",
    "melee_weapon": "Weapon",
    "ranged_weapon": "Weapon",
    "armor": "Armor",
    "shield": "Armor",
    "potion": "Consumable",
    "scroll": "Consumable",
    "consumable": "Consumable",
    "wand_staff": "Magic Item",
    "wondrous": "Magic Item",
    "ammunition": "Gear",
    "tool": "Gear",
    "container": "Gear",
    "gear": "Gear",
    "treasure": "Treasure",
    "quest": "Quest",
}

EQUIPPABLE_ITEM_TYPES = {"sword", "melee_weapon", "ranged_weapon", "armor", "shield", "wand_staff", "wondrous"}
CONSUMABLE_ITEM_TYPES = {"potion", "scroll", "consumable"}


def infer_item_type(category: str = "", name: str = "", subtype: str = "") -> str:
    """Infer a structured item_type from legacy category/name/subtype fields."""
    low_name = (name or "").lower()
    low_sub = (subtype or "").lower()
    low_cat = (category or "").lower()

    if any(k in low_name for k in ("sword", "rapier", "scimitar", "blade", "katana", "sabre", "saber", "claymore")):
        return "sword"
    if "shield" in low_name or "shield" in low_sub:
        return "shield"
    if "scroll" in low_name:
        return "scroll"
    if "potion" in low_name or "elixir" in low_name or "antitoxin" in low_name:
        return "potion"
    if any(k in low_name for k in ("wand", "staff", "rod")) or low_cat in ("wand", "staff", "rod"):
        return "wand_staff"
    if any(k in low_name for k in ("arrow", "bolt", "bullet", "needle")) or "ammunition" in low_sub:
        return "ammunition"
    if any(k in low_name for k in ("bow", "crossbow", "sling", "dart", "blowgun")) or "ranged" in low_sub:
        return "ranged_weapon"
    if "weapon" in low_cat or "melee" in low_sub:
        return "melee_weapon"
    if "armor" in low_cat or "armor" in low_sub or any(k in low_name for k in ("mail", "plate", "leather", "breastplate")):
        return "armor"
    if "tool" in low_sub or "kit" in low_name or "tools" in low_name:
        return "tool"
    if "container" in low_sub or "pack" in low_sub or "backpack" in low_name or "bag of holding" in low_name or "pouch" in low_name:
        if "gold pouch" in low_name:
            return "treasure"
        return "container"
    if low_cat in ("magic item", "wondrous", "ring"):
        return "wondrous"
    if low_cat == "consumable":
        return "consumable"
    if low_cat == "treasure":
        return "treasure"
    if low_cat == "quest":
        return "quest"
    return "gear"


def parse_cost_to_gp(raw: Any) -> float:
    """Parse a 5e cost string like '15 gp', '5 sp', '1,500 gp', or numeric value into gp float."""
    if raw is None or raw == "":
        return 0.0
    if isinstance(raw, (int, float)):
        return max(0.0, round(float(raw), 4))
    text = str(raw).strip().lower().replace(",", "")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(pp|gp|ep|sp|cp)?", text)
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = m.group(2) or "gp"
    mult = {"pp": 10.0, "gp": 1.0, "ep": 0.5, "sp": 0.1, "cp": 0.01}.get(unit, 1.0)
    return max(0.0, round(val * mult, 4))


def format_item_summary(item_type: str, props: dict[str, Any]) -> str:
    """Generate a concise human-readable mechanical summary from structured item props."""
    p = props or {}
    parts: list[str] = []
    if item_type in ("sword", "melee_weapon", "ranged_weapon"):
        if p.get("subtype"):
            parts.append(str(p["subtype"]))
        mb = int(p.get("magic_bonus", 0) or 0)
        if mb:
            parts.append(f"+{mb} atk/dmg" if mb > 0 else f"{mb} atk/dmg")
        if p.get("damage_dice"):
            parts.append(f"{p['damage_dice']} {p.get('damage_type', 'slashing')}".strip())
        if p.get("extra_damage"):
            parts.append(f"+ {p['extra_damage']}")
        if p.get("versatile_dice"):
            parts.append(f"Versatile ({p['versatile_dice']})")
        if item_type == "ranged_weapon" and (p.get("range_normal") or p.get("range_long")):
            parts.append(f"Range {p.get('range_normal', 30)}/{p.get('range_long', 120)} ft")
        elif p.get("thrown_range"):
            parts.append(f"Thrown ({p['thrown_range']})")
        if p.get("properties"):
            props_list = p["properties"] if isinstance(p["properties"], list) else [str(p["properties"])]
            if props_list:
                parts.append(", ".join(str(x) for x in props_list))
    elif item_type == "armor":
        tier = p.get("armor_tier", "Light Armor")
        base_ac = int(p.get("base_ac", 11) or 11)
        mb = int(p.get("magic_bonus", 0) or 0)
        dex_cap = p.get("dex_cap", "full")
        ac_str = f"AC {base_ac + mb}"
        if dex_cap == "full":
            ac_str += " + DEX"
        elif dex_cap == "max2":
            ac_str += " + DEX (max 2)"
        parts.extend([str(tier), ac_str])
        if int(p.get("min_str", 0) or 0) > 0:
            parts.append(f"STR {p['min_str']} req")
        if p.get("stealth_disadvantage"):
            parts.append("Stealth Disadv.")
    elif item_type == "shield":
        ac_b = int(p.get("ac_bonus", 2) or 2) + int(p.get("magic_bonus", 0) or 0)
        parts.append(f"+{ac_b} AC")
        if p.get("special_effect"):
            parts.append(str(p["special_effect"]))
    elif item_type == "potion":
        if p.get("effect_kind"):
            parts.append(str(p["effect_kind"]))
        if p.get("effect_dice"):
            parts.append(str(p["effect_dice"]))
        if p.get("action_type"):
            parts.append(str(p["action_type"]))
        if p.get("duration") and str(p["duration"]).lower() != "instant":
            parts.append(f"Duration: {p['duration']}")
    elif item_type == "scroll":
        if p.get("spell_name"):
            parts.append(f"Cast {p['spell_name']}")
        lvl = p.get("spell_level")
        if lvl is not None and lvl != "":
            parts.append("Cantrip" if int(lvl) == 0 else f"Lvl {lvl}")
        if p.get("save_dc"):
            parts.append(f"DC {p['save_dc']}")
        if p.get("attack_bonus"):
            parts.append(f"Atk {p['attack_bonus']}")
    elif item_type == "consumable":
        if p.get("effect_kind"):
            parts.append(str(p["effect_kind"]))
        if p.get("effect_dice"):
            parts.append(str(p["effect_dice"]))
        if p.get("save_dc"):
            parts.append(f"DC {p['save_dc']} {p.get('save_ability', '')}".strip())
        if p.get("range_ft"):
            parts.append(f"Range {p['range_ft']} ft")
    elif item_type == "wand_staff":
        if p.get("focus_kind"):
            parts.append(str(p["focus_kind"]))
        mc = int(p.get("max_charges", 0) or 0)
        cc = int(p.get("charges", mc) or 0)
        if mc > 0:
            parts.append(f"{cc}/{mc} charges")
        if p.get("recharge"):
            parts.append(f"Recharge: {p['recharge']}")
        if int(p.get("spell_bonus", 0) or 0):
            parts.append(f"+{int(p['spell_bonus'])} Spell Atk/DC")
    elif item_type == "wondrous":
        if p.get("slot"):
            parts.append(str(p["slot"]))
        if int(p.get("ac_bonus", 0) or 0):
            parts.append(f"+{int(p['ac_bonus'])} AC")
        if int(p.get("save_bonus", 0) or 0):
            parts.append(f"+{int(p['save_bonus'])} Saves")
        if p.get("ability_mod_note"):
            parts.append(str(p["ability_mod_note"]))
        if p.get("resistance"):
            parts.append(f"Resist {p['resistance']}")
        mc = int(p.get("max_charges", 0) or 0)
        if mc > 0:
            parts.append(f"{int(p.get('charges', mc) or 0)}/{mc} charges")
    elif item_type == "ammunition":
        if p.get("ammo_kind"):
            parts.append(str(p["ammo_kind"]))
        if int(p.get("magic_bonus", 0) or 0):
            parts.append(f"+{int(p['magic_bonus'])} Magic")
        if p.get("extra_damage"):
            parts.append(f"+ {p['extra_damage']}")
    elif item_type == "tool":
        if p.get("tool_kind"):
            parts.append(str(p["tool_kind"]))
        if p.get("linked_ability"):
            parts.append(f"({str(p['linked_ability']).upper()})")
        if int(p.get("max_uses", 0) or 0) > 0:
            parts.append(f"{int(p.get('uses', p['max_uses']) or 0)}/{p['max_uses']} uses")
    elif item_type == "container":
        if p.get("capacity_lb"):
            parts.append(f"Holds {p['capacity_lb']} lb")
        if p.get("extradimensional"):
            parts.append("Extradimensional")
    elif item_type == "gear":
        if p.get("gear_subtype"):
            parts.append(str(p["gear_subtype"]))
        if int(p.get("bright_light_ft", 0) or 0) > 0:
            parts.append(f"Light {p['bright_light_ft']}/{p.get('dim_light_ft', p['bright_light_ft'])} ft")
        if p.get("duration"):
            parts.append(str(p["duration"]))
    elif item_type == "treasure":
        if p.get("material"):
            parts.append(str(p["material"]))
        if p.get("origin"):
            parts.append(str(p["origin"]))
    elif item_type == "quest":
        if p.get("quest_link"):
            parts.append(f"Quest: {p['quest_link']}")
        if p.get("unlock_target"):
            parts.append(f"Key: {p['unlock_target']}")

    if p.get("requires_attunement"):
        parts.append("Requires Attunement")
    return " · ".join(x for x in parts if x)


def normalize_item(raw: dict[str, Any], *, keep_id: bool = True, is_dm: bool = True) -> dict[str, Any]:
    """Normalize an item payload into the unified structured item model across inventory, library, chests, and shops."""
    name = str(raw.get("name") or "New Item").strip()[:100]
    raw_type = str(raw.get("item_type") or "").strip().lower()
    if raw_type not in ITEM_TYPE_TO_CATEGORY:
        raw_type = infer_item_type(str(raw.get("category") or ""), name, str(raw.get("subtype") or ""))
    category = ITEM_TYPE_TO_CATEGORY.get(raw_type, str(raw.get("category") or "Gear"))

    props_in = raw.get("props") if isinstance(raw.get("props"), dict) else {}
    props = copy.deepcopy(props_in)

    # Ensure current charges/uses initialized cleanly if max is set
    if "max_charges" in props:
        try:
            mc = max(0, int(props.get("max_charges") or 0))
            props["max_charges"] = mc
            if "charges" not in props or props["charges"] is None:
                props["charges"] = mc
            else:
                props["charges"] = max(0, min(mc, int(props.get("charges") or 0))) if mc > 0 else 0
        except (ValueError, TypeError):
            props["max_charges"] = 0
            props["charges"] = 0
    if "max_uses" in props:
        try:
            mu = max(0, int(props.get("max_uses") or 0))
            props["max_uses"] = mu
            if "uses" not in props or props["uses"] is None:
                props["uses"] = mu
            else:
                props["uses"] = max(0, min(mu, int(props.get("uses") or 0))) if mu > 0 else 0
        except (ValueError, TypeError):
            props["max_uses"] = 0
            props["uses"] = 0

    try:
        qty = max(1, int(raw.get("qty", 1) or 1))
    except (ValueError, TypeError):
        qty = 1
    try:
        weight = max(0.0, round(float(raw.get("weight", 0.0) or 0.0), 3))
    except (ValueError, TypeError):
        weight = 0.0

    val_gp = parse_cost_to_gp(raw.get("value_gp", raw.get("price_gp", raw.get("cost", 0.0))))
    desc = str(raw.get("description") or "").strip()
    if not desc:
        desc = format_item_summary(raw_type, props)

    item_id = str(raw.get("id") or "") if keep_id else ""
    return {
        "id": item_id or new_id("itm"),
        "name": name,
        "item_type": raw_type,
        "qty": qty,
        "weight": weight,
        "value_gp": val_gp,
        "category": category,
        "rarity": str(raw.get("rarity") or "Common"),
        "description": desc,
        "props": props,
        "equipped": bool(raw.get("equipped", False)),
        "attuned": bool(raw.get("attuned", False)),
        "unidentified": bool(raw.get("unidentified", False)) if is_dm else False,
        "hidden": bool(raw.get("hidden", False)) if is_dm else False,
    }


def compute_ability_mod(sheet: dict[str, Any], ab_key: str) -> int:
    ab = (sheet.get("abilities") or {}).get(ab_key) or {}
    ov = ab.get("mod_override")
    if ov is not None and ov != "":
        try:
            return int(ov)
        except (ValueError, TypeError):
            pass
    try:
        score = int(ab.get("score", 10) or 10)
    except (ValueError, TypeError):
        score = 10
    return (score - 10) // 2


def compute_save_mod(sheet: dict[str, Any], ab_key: str) -> int:
    ab = (sheet.get("abilities") or {}).get(ab_key) or {}
    ov = ab.get("save_override")
    if ov is not None and ov != "":
        try:
            return int(ov)
        except (ValueError, TypeError):
            pass
    pb = int(sheet.get("proficiency_bonus", 2) or 2)
    base = compute_ability_mod(sheet, ab_key) + (pb if ab.get("save_prof") else 0)
    # Include equipped wondrous item save bonus if any
    bonus = 0
    for it in (sheet.get("inventory") or []):
        if it.get("equipped") and isinstance(it.get("props"), dict):
            bonus += int(it["props"].get("save_bonus", 0) or 0)
    return base + bonus


def compute_skill_mod(sheet: dict[str, Any], skill_key: str) -> int:
    skill_map = {k: ab for k, _lbl, ab in SKILL_LIST}
    ab_key = skill_map.get(skill_key, "wis")
    sk = (sheet.get("skills") or {}).get(skill_key) or {}
    ov = sk.get("override")
    if ov is not None and ov != "":
        try:
            return int(ov)
        except (ValueError, TypeError):
            pass
    pb = int(sheet.get("proficiency_bonus", 2) or 2)
    prof = int(sk.get("prof", 0) or 0)
    return compute_ability_mod(sheet, ab_key) + pb * prof


def compute_sheet_passives(sheet: dict[str, Any]) -> dict[str, int]:
    """Compute AC, Passive Perception, Investigation, Insight, and Spell Save DC."""
    pb = int(sheet.get("proficiency_bonus", 2) or 2)
    sc = sheet.get("spellcasting") or {}
    sc_ab = sc.get("ability") or "int"
    raw_dc = sc.get("save_dc")
    try:
        spell_dc = int(raw_dc) if raw_dc not in (None, "") else (8 + pb + compute_ability_mod(sheet, sc_ab))
    except (ValueError, TypeError):
        spell_dc = 8 + pb + compute_ability_mod(sheet, sc_ab)
    return {
        "ac": int(sheet.get("ac", 10) or 10),
        "perception": 10 + compute_skill_mod(sheet, "perception"),
        "investigation": 10 + compute_skill_mod(sheet, "investigation"),
        "insight": 10 + compute_skill_mod(sheet, "insight"),
        "spell_dc": spell_dc,
    }


def build_weapon_attack_from_item(sheet: dict[str, Any], item: dict[str, Any]) -> dict[str, Any]:
    """Build a 5e Character Sheet attack entry directly from a structured weapon item."""
    props = item.get("props") or {}
    itype = item.get("item_type", "melee_weapon")
    pb = int(sheet.get("proficiency_bonus", 2) or 2)
    str_mod = compute_ability_mod(sheet, "str")
    dex_mod = compute_ability_mod(sheet, "dex")
    w_props = props.get("properties") or []
    is_finesse = any(str(x).lower() == "finesse" for x in w_props)
    if itype == "ranged_weapon":
        ab_mod = max(str_mod, dex_mod) if is_finesse else dex_mod
    else:
        ab_mod = max(str_mod, dex_mod) if is_finesse else str_mod
    magic_b = int(props.get("magic_bonus", 0) or 0)
    atk_bonus = ab_mod + pb + magic_b
    dmg_mod = ab_mod + magic_b
    dmg_dice = str(props.get("damage_dice") or "1d6").strip()
    dmg_type = str(props.get("damage_type") or "slashing").strip()
    mod_str = f"+{dmg_mod}" if dmg_mod > 0 else (str(dmg_mod) if dmg_mod < 0 else "")
    dmg_str = f"{dmg_dice}{mod_str} {dmg_type}".strip()
    if props.get("extra_damage"):
        dmg_str += f" + {props['extra_damage']}"
    notes_bits = []
    if props.get("versatile_dice"):
        notes_bits.append(f"Versatile {props['versatile_dice']}{mod_str}")
    if itype == "ranged_weapon" and (props.get("range_normal") or props.get("range_long")):
        notes_bits.append(f"Range {props.get('range_normal', 30)}/{props.get('range_long', 120)} ft")
    elif props.get("thrown_range"):
        notes_bits.append(f"Thrown {props['thrown_range']}")
    if w_props:
        notes_bits.append(", ".join(str(x) for x in w_props))
    return {
        "id": f"atk_itm_{item['id']}",
        "source_item_id": item["id"],
        "name": item["name"],
        "bonus": f"+{atk_bonus}" if atk_bonus >= 0 else str(atk_bonus),
        "damage": dmg_str,
        "notes": " · ".join(notes_bits),
    }


def compute_equipped_ac(sheet: dict[str, Any]) -> int | None:
    """Calculate total AC from currently equipped armor, shield, and wondrous AC bonus items. Returns None if no AC gear equipped."""
    inv = sheet.get("inventory") or []
    dex_mod = compute_ability_mod(sheet, "dex")
    equipped_armor = None
    shield_bonus = 0
    misc_ac_bonus = 0
    has_any = False

    for it in inv:
        if not it.get("equipped"):
            continue
        itype = it.get("item_type") or infer_item_type(it.get("category", ""), it.get("name", ""))
        props = it.get("props") or {}
        if itype == "armor":
            has_any = True
            equipped_armor = props
        elif itype == "shield":
            has_any = True
            shield_bonus = max(shield_bonus, int(props.get("ac_bonus", 2) or 2) + int(props.get("magic_bonus", 0) or 0))
        elif itype == "wondrous" and int(props.get("ac_bonus", 0) or 0) != 0:
            has_any = True
            misc_ac_bonus += int(props.get("ac_bonus", 0) or 0)

    if not has_any:
        return None

    if equipped_armor is not None:
        base_ac = int(equipped_armor.get("base_ac", 11) or 11) + int(equipped_armor.get("magic_bonus", 0) or 0)
        dex_cap = equipped_armor.get("dex_cap", "full")
        if dex_cap == "none":
            applied_dex = 0
        elif dex_cap == "max2":
            applied_dex = min(2, dex_mod)
        else:
            applied_dex = dex_mod
        return max(1, base_ac + applied_dex + shield_bonus + misc_ac_bonus)
    return max(1, 10 + dex_mod + shield_bonus + misc_ac_bonus)


# =============================================================================
# 5e CURRENCY ARITHMETIC (EXACT COPPER BASE)
# =============================================================================

COIN_CP_VALUES = {"pp": 1000, "gp": 100, "ep": 50, "sp": 10, "cp": 1}


def currency_to_cp(cur: dict[str, Any] | None) -> int:
    if not cur:
        return 0
    total = 0
    for coin, mult in COIN_CP_VALUES.items():
        try:
            total += max(0, int(cur.get(coin, 0) or 0)) * mult
        except (ValueError, TypeError):
            pass
    return total


def cp_to_coin_breakdown(total_cp: int) -> dict[str, int]:
    """Convert copper amount into clean gp / sp / cp breakdown (no awkward ep)."""
    rem = max(0, int(total_cp))
    gp = rem // 100
    rem %= 100
    sp = rem // 10
    cp = rem % 10
    return {"cp": cp, "sp": sp, "ep": 0, "gp": gp, "pp": 0}


def add_cp_to_currency(cur: dict[str, Any], add_cp: int) -> dict[str, int]:
    out = {c: max(0, int(cur.get(c, 0) or 0)) for c in ("cp", "sp", "ep", "gp", "pp")}
    added = cp_to_coin_breakdown(add_cp)
    for c in ("gp", "sp", "cp"):
        out[c] += added[c]
    return out


def deduct_cp_from_currency(cur: dict[str, Any], cost_cp: int) -> tuple[bool, dict[str, int]]:
    """Deduct cost_cp from currency dict using exact change-making. Returns (ok, new_currency)."""
    have_cp = currency_to_cp(cur)
    need_cp = max(0, int(cost_cp))
    if have_cp < need_cp:
        return False, {c: max(0, int(cur.get(c, 0) or 0)) for c in ("cp", "sp", "ep", "gp", "pp")}
    out = {c: max(0, int(cur.get(c, 0) or 0)) for c in ("cp", "sp", "ep", "gp", "pp")}
    # Try simple gp-only deduction if possible to preserve platinum/silver nicely
    if need_cp % 100 == 0 and out["gp"] * 100 >= need_cp:
        out["gp"] -= need_cp // 100
        return True, out
    # General exact change-making across denominations
    leftover = have_cp - need_cp
    # Preserve platinum as much as possible if they had platinum
    pp = min(out["pp"], leftover // 1000)
    leftover -= pp * 1000
    gp = leftover // 100
    leftover %= 100
    sp = leftover // 10
    cp = leftover % 10
    return True, {"cp": cp, "sp": sp, "ep": 0, "gp": gp, "pp": pp}


# =============================================================================
# 5e ENCOUNTER DIFFICULTY & CR -> XP CALCULATOR
# =============================================================================

CR_XP_TABLE: dict[str, int] = {
    "0": 10,
    "1/8": 25,
    "1/4": 50,
    "1/2": 100,
    "1": 200,
    "2": 450,
    "3": 700,
    "4": 1100,
    "5": 1800,
    "6": 2300,
    "7": 2900,
    "8": 3900,
    "9": 5000,
    "10": 5900,
    "11": 7200,
    "12": 8400,
    "13": 10000,
    "14": 11500,
    "15": 13000,
    "16": 15000,
    "17": 18000,
    "18": 20000,
    "19": 22000,
    "20": 25000,
    "21": 33000,
    "22": 41000,
    "23": 50000,
    "24": 62000,
    "25": 75000,
    "30": 155000,
}

# Level -> (Easy, Medium, Hard, Deadly) per character
LEVEL_XP_THRESHOLDS: dict[int, tuple[int, int, int, int]] = {
    1: (25, 50, 75, 100),
    2: (50, 100, 150, 200),
    3: (75, 150, 225, 400),
    4: (125, 250, 375, 500),
    5: (250, 500, 750, 1100),
    6: (300, 600, 900, 1400),
    7: (350, 750, 1100, 1700),
    8: (450, 900, 1400, 2100),
    9: (550, 1100, 1600, 2400),
    10: (600, 1200, 1900, 2800),
    11: (800, 1600, 2400, 3600),
    12: (1000, 2000, 3000, 4500),
    13: (1100, 2200, 3400, 5100),
    14: (1250, 2500, 3800, 5700),
    15: (1400, 2800, 4300, 6400),
    16: (1600, 3200, 4800, 7200),
    17: (2000, 3900, 5900, 8800),
    18: (2100, 4200, 6300, 9500),
    19: (2400, 4900, 7300, 10900),
    20: (2800, 5700, 8500, 12700),
}


def calculate_encounter_difficulty(entries: list[dict[str, Any]], player_levels: list[int]) -> dict[str, Any]:
    """Compute official 5e encounter XP, adjusted XP, party thresholds, and difficulty rating."""
    levels = [max(1, min(20, int(l or 1))) for l in (player_levels or [1, 1, 1, 1])]
    party_size = len(levels)
    easy = sum(LEVEL_XP_THRESHOLDS[l][0] for l in levels)
    medium = sum(LEVEL_XP_THRESHOLDS[l][1] for l in levels)
    hard = sum(LEVEL_XP_THRESHOLDS[l][2] for l in levels)
    deadly = sum(LEVEL_XP_THRESHOLDS[l][3] for l in levels)

    raw_xp = 0
    total_monsters = 0
    for e in entries or []:
        qty = max(1, int(e.get("qty", 1) or 1))
        cr = str(e.get("cr") or "1/4").strip()
        raw_xp += CR_XP_TABLE.get(cr, 50) * qty
        total_monsters += qty

    # Standard DMG monster count multipliers
    mult_steps = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0]
    if total_monsters <= 1:
        idx = 1
    elif total_monsters == 2:
        idx = 2
    elif total_monsters <= 6:
        idx = 3
    elif total_monsters <= 10:
        idx = 4
    elif total_monsters <= 14:
        idx = 5
    else:
        idx = 6
    if party_size < 3:
        idx = min(len(mult_steps) - 1, idx + 1)
    elif party_size >= 6:
        idx = max(0, idx - 1)
    multiplier = mult_steps[idx] if total_monsters > 0 else 1.0
    adjusted_xp = int(round(raw_xp * multiplier))

    if total_monsters == 0 or adjusted_xp < easy:
        rating = "Trivial"
    elif adjusted_xp < medium:
        rating = "Easy"
    elif adjusted_xp < hard:
        rating = "Medium"
    elif adjusted_xp < deadly:
        rating = "Hard"
    else:
        rating = "Deadly"

    return {
        "total_monsters": total_monsters,
        "raw_xp": raw_xp,
        "multiplier": multiplier,
        "adjusted_xp": adjusted_xp,
        "rating": rating,
        "thresholds": {"easy": easy, "medium": medium, "hard": hard, "deadly": deadly},
        "party_size": party_size,
    }


def default_encounter_packs() -> list[dict[str, Any]]:
    return [
        {
            "id": "enc_goblin_ambush",
            "name": "Roadside Goblin Ambush",
            "description": "4 Goblin scouts flanking from the treeline backed by 1 Bugbear brute.",
            "map_id": "map_starter",
            "default_hidden": True,
            "entries": [
                {
                    "id": "ee_1",
                    "name": "Goblin",
                    "cr": "1/4",
                    "size": "small",
                    "hp": 7,
                    "ac": 15,
                    "speed": "30 ft",
                    "creature_type": "Humanoid",
                    "abilities": {"str": 8, "dex": 14, "con": 10, "int": 10, "wis": 8, "cha": 8},
                    "attacks": [{"name": "Scimitar", "bonus": "+4", "damage": "1d6+2 slashing", "notes": "5 ft"}],
                    "traits": "Nimble Escape (Disengage/Hide as bonus action).",
                    "notes": "",
                    "qty": 4,
                    "hidden": True,
                },
                {
                    "id": "ee_2",
                    "name": "Bugbear",
                    "cr": "1",
                    "size": "medium",
                    "hp": 27,
                    "ac": 16,
                    "speed": "30 ft",
                    "creature_type": "Humanoid",
                    "abilities": {"str": 15, "dex": 14, "con": 13, "int": 8, "wis": 11, "cha": 9},
                    "attacks": [{"name": "Morningstar", "bonus": "+4", "damage": "2d8+2 piercing", "notes": "Brute"}],
                    "traits": "Surprise Attack (+2d6 dmg round 1).",
                    "notes": "Commands the ambush.",
                    "qty": 1,
                    "hidden": True,
                },
            ],
            "created_at": now_ts(),
        },
        {
            "id": "enc_crypt_patrol",
            "name": "Chasm Crypt Guardians",
            "description": "Skeleton patrol led by a Ghoul stalking the dark bridge.",
            "map_id": "map_dungeon",
            "default_hidden": False,
            "entries": [
                {
                    "id": "ee_3",
                    "name": "Skeleton",
                    "cr": "1/4",
                    "size": "medium",
                    "hp": 13,
                    "ac": 13,
                    "speed": "30 ft",
                    "creature_type": "Undead",
                    "abilities": {"str": 10, "dex": 14, "con": 15, "int": 6, "wis": 8, "cha": 5},
                    "attacks": [{"name": "Shortsword", "bonus": "+4", "damage": "1d6+2 piercing", "notes": "5 ft"}],
                    "traits": "Vulnerable to bludgeoning.",
                    "notes": "",
                    "qty": 3,
                    "hidden": False,
                },
                {
                    "id": "ee_4",
                    "name": "Ghoul",
                    "cr": "1",
                    "size": "medium",
                    "hp": 22,
                    "ac": 12,
                    "speed": "30 ft",
                    "creature_type": "Undead",
                    "abilities": {"str": 13, "dex": 15, "con": 10, "int": 7, "wis": 10, "cha": 6},
                    "attacks": [{"name": "Claws", "bonus": "+4", "damage": "2d4+2 slashing", "notes": "DC 10 CON or Paralyzed"}],
                    "traits": "Immune to poison & exhaustion.",
                    "notes": "",
                    "qty": 1,
                    "hidden": False,
                },
            ],
            "created_at": now_ts(),
        },
    ]


def default_handouts() -> list[dict[str, Any]]:
    return [
        {
            "id": "hnd_bounty_notice",
            "title": "Bounty Notice — The Chasm Bridge",
            "category": "Quest",
            "image_url": "",
            "summary": "Posted on the Crossroads Tavern hearth by Captain Rowan.",
            "body": "BY ORDER OF THE WATCH:\nStrange tremors and skeletal patrols have been spotted beneath the Chasm Bridge. A reward of 250 gp awaits any company able to clear the North Sanctum and recover the missing courier's satchel.",
            "dm_notes": "Captain Rowan knows the courier carried a sealed cipher letter addressed to the Lord Mayor.",
            "shared_notes": "",
            "visibility": "all",
            "visible_player_ids": [],
            "revealed_at": now_ts(),
            "created_at": now_ts(),
        },
        {
            "id": "hnd_captain_rowan",
            "title": "Captain Rowan of the Crossroads Watch",
            "category": "NPC",
            "image_url": "",
            "summary": "Grizzled veteran guarding the east road caravan post.",
            "body": "A silver-haired watch captain with a chipped steel pauldron and a dry sense of humor. Fiercely protective of travelers passing through the Crossroads Tavern.",
            "dm_notes": "Secretly suspects a spy inside the tavern staff; responds well to DC 13 Persuasion.",
            "shared_notes": "",
            "visibility": "hidden",
            "visible_player_ids": [],
            "revealed_at": None,
            "created_at": now_ts(),
        },
    ]


def default_shops() -> list[dict[str, Any]]:
    return [
        {
            "id": "shop_crossroads",
            "name": "Crossroads Outfitter & Apothecary",
            "keeper_name": "Maren the Quartermaster",
            "description": "Travel gear, honed blades, shields, and fresh alchemical brews for adventurers heading east.",
            "is_open": False,
            "price_multiplier": 1.0,
            "buyback_rate": 0.5,
            "require_approval": False,
            "allow_player_selling": True,
            "stock": [
                {
                    **normalize_item(
                        {
                            "id": "stk_longsword",
                            "name": "Longsword",
                            "item_type": "sword",
                            "weight": 3.0,
                            "value_gp": 15.0,
                            "rarity": "Common",
                            "description": "1d8 slashing · Versatile (1d10)",
                            "props": {"subtype": "Longsword", "damage_dice": "1d8", "damage_type": "slashing", "magic_bonus": 0, "versatile_dice": "1d10", "properties": ["Versatile"]},
                        }
                    ),
                    "price_gp": 15.0,
                    "stock_qty": 3,
                },
                {
                    **normalize_item(
                        {
                            "id": "stk_shield",
                            "name": "Steel Heater Shield",
                            "item_type": "shield",
                            "weight": 6.0,
                            "value_gp": 10.0,
                            "rarity": "Common",
                            "description": "+2 AC (requires 1 free hand)",
                            "props": {"ac_bonus": 2, "magic_bonus": 0},
                        }
                    ),
                    "price_gp": 10.0,
                    "stock_qty": 2,
                },
                {
                    **normalize_item(
                        {
                            "id": "stk_potion_heal",
                            "name": "Potion of Healing",
                            "item_type": "potion",
                            "weight": 0.5,
                            "value_gp": 50.0,
                            "rarity": "Common",
                            "description": "Regain 2d4 + 2 HP when consumed.",
                            "props": {"effect_kind": "Healing", "effect_dice": "2d4+2", "action_type": "Action", "duration": "Instant", "uses": 1, "max_uses": 1},
                        }
                    ),
                    "price_gp": 50.0,
                    "stock_qty": 5,
                },
                {
                    **normalize_item(
                        {
                            "id": "stk_torch",
                            "name": "Torch",
                            "item_type": "gear",
                            "weight": 1.0,
                            "value_gp": 0.01,
                            "rarity": "Common",
                            "description": "20 ft bright / +20 ft dim light for 1 hr.",
                            "props": {"gear_subtype": "Light Source", "bright_light_ft": 20, "dim_light_ft": 20, "duration": "1 hr"},
                        }
                    ),
                    "price_gp": 0.01,
                    "stock_qty": -1,
                },
            ],
        }
    ]


ENCOUNTER_BUILDER_BACKGROUNDS: list[dict[str, Any]] = [
    {
        "id": "cave",
        "name": "Cavern / Cave",
        "category": "Underground",
        "description": "Dark stone cavern with stalagmites, glowing crystals, and an underground pool.",
        "image_url": "/static/assets/battle_bg_cave.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "arena",
        "name": "Gladiator Arena",
        "category": "Urban",
        "description": "Sandy circular fighting pit with tiered walls, iron gates, and stone pillars.",
        "image_url": "/static/assets/battle_bg_arena.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "battlefield",
        "name": "Open Battlefield",
        "category": "Wilderness",
        "description": "Muddy churned ground with wooden barricades, craters, boulders, and banners.",
        "image_url": "/static/assets/battle_bg_battlefield.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "forest",
        "name": "Forest Clearing",
        "category": "Wilderness",
        "description": "Woodland glade framed by thick tree canopies, fallen logs, and a campfire ring.",
        "image_url": "/static/assets/battle_bg_forest.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "tavern",
        "name": "Tavern / Inn",
        "category": "Interior",
        "description": "Warm timber inn with a bar counter, hearth fireplace, stairs, rug, and tables.",
        "image_url": "/static/assets/battle_bg_tavern.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "dungeon",
        "name": "Dungeon Hall",
        "category": "Underground",
        "description": "Flagstone chamber with heavy square pillars, iron grate, side alcoves, and dais.",
        "image_url": "/static/assets/battle_bg_dungeon.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "bridge",
        "name": "River Bridge",
        "category": "Wilderness",
        "description": "Wide stone arch bridge spanning a rushing river with boulders and forested banks.",
        "image_url": "/static/assets/battle_bg_bridge.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "crypt",
        "name": "Ancient Crypt",
        "category": "Underground",
        "description": "Catacombs with sarcophagi, burial alcoves, pillars, and a central ritual circle.",
        "image_url": "/static/assets/battle_bg_crypt.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "mountain",
        "name": "Mountain Pass",
        "category": "Wilderness",
        "description": "Narrow cliffside trail bordered by deep chasms, snowdrifts, and boulder cover.",
        "image_url": "/static/assets/battle_bg_mountain.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
    {
        "id": "ship",
        "name": "Ship Deck / Docks",
        "category": "Coastal",
        "description": "Planked sailing ship moored to a harbor pier with masts, cargo grate, and gangplanks.",
        "image_url": "/static/assets/battle_bg_ship.svg",
        "width": 1600,
        "height": 1000,
        "grid_size": 64,
    },
]



