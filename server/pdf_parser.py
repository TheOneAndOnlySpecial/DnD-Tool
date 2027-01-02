"""Pure-Python AcroForm PDF Character Sheet Parser (supports D&D Beyond 5e / 2024 PDFs).

Zero external dependencies: parses literal PDF strings (...), hex UTF-16BE strings (<FEFF...>),
and FlateDecode compressed streams when present.
"""

from __future__ import annotations

import re
import zlib
from typing import Any

from .models import clamp_basic_sheet_rules, default_character_sheet, new_id


def _read_pdf_literal(buf: bytes, idx: int) -> tuple[str, int]:
    """Read a PDF literal string starting at '('."""
    i = idx + 1
    out = bytearray()
    depth = 1
    n = len(buf)
    while i < n and depth > 0:
        b = buf[i]
        if b == 92:  # backslash escape
            i += 1
            if i >= n:
                break
            nb = buf[i]
            if nb in b"01234567":
                octs = bytes([nb])
                for _ in range(2):
                    if i + 1 < n and buf[i + 1] in b"01234567":
                        i += 1
                        octs += bytes([buf[i]])
                    else:
                        break
                out.append(int(octs, 8) & 0xFF)
            elif nb == ord("n"):
                out.append(10)
            elif nb == ord("r"):
                out.append(13)
            elif nb == ord("t"):
                out.append(9)
            elif nb == ord("b"):
                out.append(8)
            elif nb == ord("f"):
                out.append(12)
            elif nb in (10, 13):
                if nb == 13 and i + 1 < n and buf[i + 1] == 10:
                    i += 1
            else:
                out.append(nb)
        elif b == ord("("):
            depth += 1
            out.append(b)
        elif b == ord(")"):
            depth -= 1
            if depth > 0:
                out.append(b)
        else:
            out.append(b)
        i += 1

    raw = bytes(out)
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", "ignore"), i
    if raw.startswith(b"\xff\xfe"):
        return raw[2:].decode("utf-16-le", "ignore"), i
    return raw.decode("cp1252", "ignore"), i


def _read_pdf_hex(buf: bytes, idx: int) -> tuple[str, int]:
    """Read a PDF hex string starting at '<' (not '<<')."""
    end = buf.find(b">", idx + 1)
    if end == -1:
        return "", len(buf)
    hex_bytes = re.sub(rb"\s+", b"", buf[idx + 1 : end])
    if len(hex_bytes) % 2 == 1:
        hex_bytes += b"0"
    try:
        raw = bytes.fromhex(hex_bytes.decode("ascii"))
    except ValueError:
        return "", end + 1
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", "ignore"), end + 1
    if raw.startswith(b"\xff\xfe"):
        return raw[2:].decode("utf-16-le", "ignore"), end + 1
    return raw.decode("cp1252", "ignore"), end + 1


def _extract_fields_from_chunk(chunk: bytes, fields: dict[str, str]) -> None:
    """Scan PDF object dictionaries inside a byte buffer for /T and /V AcroForm pairs."""
    # Find every dictionary block that contains /T
    objs = re.findall(rb"\d+\s+\d+\s+obj\b(.*?)endobj", chunk, re.S)
    candidates = objs if objs else [chunk]
    for obj in candidates:
        if b"/T" not in obj:
            continue
        m_t = re.search(rb"/T\s*(\(|<(?![<]))", obj)
        if not m_t:
            continue
        tok = m_t.group(1)
        if tok == b"(":
            name, _ = _read_pdf_literal(obj, m_t.start(1))
        else:
            name, _ = _read_pdf_hex(obj, m_t.start(1))
        name = name.strip()
        if not name:
            continue

        val = ""
        m_v = re.search(rb"/V\s*(\(|<(?![<])|/[^\s/<>\[\]]+)", obj)
        if m_v:
            vtok = m_v.group(1)
            if vtok == b"(":
                val, _ = _read_pdf_literal(obj, m_v.start(1))
            elif vtok == b"<":
                val, _ = _read_pdf_hex(obj, m_v.start(1))
            elif vtok.startswith(b"/"):
                val = vtok[1:].decode("latin1", "ignore")

        cleaned = val.replace("\r\n", "\n").replace("\r", "\n").strip()
        if cleaned and cleaned not in ("Off", "off"):
            # Keep first non-empty or longer value if repeated across pages
            if name not in fields or len(cleaned) > len(fields[name]):
                fields[name] = cleaned


MAX_PDF_STREAMS = 250
MAX_PDF_STREAM_COMPRESSED_BYTES = 2_000_000
MAX_PDF_STREAM_DECOMPRESSED_BYTES = 4 * 1024 * 1024   # 4 MB per stream
MAX_PDF_TOTAL_DECOMPRESSED_BYTES = 16 * 1024 * 1024   # 16 MB total per PDF


def extract_pdf_acroform_fields(pdf_bytes: bytes) -> dict[str, str]:
    """Extract all AcroForm field name -> text value mappings from a PDF (zip-bomb safe)."""
    fields: dict[str, str] = {}
    _extract_fields_from_chunk(pdf_bytes, fields)

    # Also decompress FlateDecode object streams (e.g., PDF 1.5+ ObjStm) with strict size caps
    total_decompressed = 0
    stream_count = 0
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", pdf_bytes, re.S):
        stream_count += 1
        if stream_count > MAX_PDF_STREAMS or total_decompressed >= MAX_PDF_TOTAL_DECOMPRESSED_BYTES:
            break
        stream_data = m.group(1)
        if len(stream_data) > MAX_PDF_STREAM_COMPRESSED_BYTES:
            continue
        try:
            decomp = zlib.decompressobj()
            decompressed = decomp.decompress(stream_data, MAX_PDF_STREAM_DECOMPRESSED_BYTES + 1)
            if len(decompressed) > MAX_PDF_STREAM_DECOMPRESSED_BYTES or decomp.unconsumed_tail:
                # Reject oversized / potential zip-bomb stream safely
                continue
            total_decompressed += len(decompressed)
            if b"/T" in decompressed:
                _extract_fields_from_chunk(decompressed, fields)
        except Exception:
            continue

    return fields


def _int_from(val: str | None, default: int = 0) -> int:
    if not val:
        return default
    m = re.search(r"-?\d+", str(val))
    return int(m.group(0)) if m else default


def _float_from(val: str | None, default: float = 0.0) -> float:
    if not val:
        return default
    m = re.search(r"-?\d+(?:\.\d+)?", str(val))
    return float(m.group(0)) if m else default


def _lookup(fields: dict[str, str], *keys: str) -> str:
    lower_map = {k.strip().lower(): v for k, v in fields.items()}
    for k in keys:
        if k in fields and fields[k]:
            return fields[k]
        lk = k.strip().lower()
        if lk in lower_map and lower_map[lk]:
            return lower_map[lk]
    return ""


def parse_character_pdf(pdf_bytes: bytes) -> dict[str, Any]:
    """Parse a D&D 5e / 2024 character sheet PDF into our Character Sheet schema."""
    fields = extract_pdf_acroform_fields(pdf_bytes)
    if not fields:
        raise ValueError(
            "No fillable character sheet fields were detected in this PDF. "
            "Please export a standard D&D Beyond or fillable 5e PDF character sheet."
        )

    char_name = _lookup(fields, "CharacterName", "CharacterName2", "Character Name") or "Imported Hero"
    player_name = _lookup(fields, "PLAYER NAME", "PLAYER NAME2", "PlayerName")
    sheet = default_character_sheet(character_name=char_name, player_name=player_name)

    # Class & Level (e.g., "Paladin 4" or "Fighter 3 / Rogue 2")
    cls_lvl = _lookup(fields, "CLASS  LEVEL", "CLASS LEVEL", "ClassLevel")
    if cls_lvl:
        lvls = [int(x) for x in re.findall(r"\b(\d+)\b", cls_lvl)]
        sheet["level"] = max(1, sum(lvls)) if lvls else 1
        cls_only = re.sub(r"\s*\d+\s*", " ", cls_lvl).strip(" /")
        sheet["class_name"] = cls_only or cls_lvl
    else:
        sheet["class_name"] = _lookup(fields, "Class") or "Adventurer"

    sheet["race"] = _lookup(fields, "RACE", "RACE2", "Race", "Species") or sheet["race"]
    sheet["background"] = _lookup(fields, "BACKGROUND", "BACKGROUND2", "Background")
    sheet["alignment"] = _lookup(fields, "ALIGNMENT", "Alignment")

    # Core Combat Stats
    max_hp = _int_from(_lookup(fields, "MaxHP", "HPMax"), 20)
    cur_hp_raw = _lookup(fields, "CurrentHP", "HPCurrent")
    cur_hp = _int_from(cur_hp_raw, max_hp) if cur_hp_raw and cur_hp_raw != "--" else max_hp
    temp_hp_raw = _lookup(fields, "TempHP", "HPTemp")
    temp_hp = _int_from(temp_hp_raw, 0) if temp_hp_raw and temp_hp_raw != "--" else 0

    sheet["max_hp"] = max(1, max_hp)
    sheet["hp"] = max(0, cur_hp)
    sheet["temp_hp"] = max(0, temp_hp)
    sheet["ac"] = _int_from(_lookup(fields, "AC"), 10)
    sheet["initiative_bonus"] = _int_from(_lookup(fields, "Init", "Initiative"), 0)
    sheet["proficiency_bonus"] = max(1, _int_from(_lookup(fields, "ProfBonus", "Proficiency Bonus"), 2))
    speed = _lookup(fields, "Speed")
    if speed:
        speed = re.sub(r"\s*\(Walking\)\s*", "", speed, flags=re.IGNORECASE).strip()
        sheet["speed"] = speed
    hit_dice = _lookup(fields, "Total", "HDTotal")
    if hit_dice:
        sheet["hit_dice"] = hit_dice

    # Ability Scores & Saving Throw Proficiencies
    ab_map = [
        ("str", "STR", "StrProf", "ST Strength"),
        ("dex", "DEX", "DexProf", "ST Dexterity"),
        ("con", "CON", "ConProf", "ST Constitution"),
        ("int", "INT", "IntProf", "ST Intelligence"),
        ("wis", "WIS", "WisProf", "ST Wisdom"),
        ("cha", "CHA", "ChaProf", "ST Charisma"),
    ]
    prof_b = sheet["proficiency_bonus"]
    for key, score_k, prof_k, st_k in ab_map:
        score = _int_from(_lookup(fields, score_k), 10)
        mod = (score - 10) // 2
        st_prof_raw = _lookup(fields, prof_k)
        st_val_raw = _lookup(fields, st_k)
        save_prof = False
        if st_prof_raw and st_prof_raw.lower() not in ("", "off", "0", "--"):
            save_prof = True
        elif st_val_raw:
            st_num = _int_from(st_val_raw, mod)
            if st_num >= mod + prof_b:
                save_prof = True
        sheet["abilities"][key] = {
            "score": score,
            "mod_override": None,
            "save_prof": save_prof,
            "save_override": None,
        }

    # Skills & Proficiency / Expertise
    skill_pdf_map = [
        ("acrobatics", "AcrobaticsProf", "Acrobatics"),
        ("animal_handling", "AnimalHandlingProf", "Animal"),
        ("arcana", "ArcanaProf", "Arcana"),
        ("athletics", "AthleticsProf", "Athletics"),
        ("deception", "DeceptionProf", "Deception"),
        ("history", "HistoryProf", "History"),
        ("insight", "InsightProf", "Insight"),
        ("intimidation", "IntimidationProf", "Intimidation"),
        ("investigation", "InvestigationProf", "Investigation"),
        ("medicine", "MedicineProf", "Medicine"),
        ("nature", "NatureProf", "Nature"),
        ("perception", "PerceptionProf", "Perception"),
        ("performance", "PerformanceProf", "Performance"),
        ("persuasion", "PersuasionProf", "Persuasion"),
        ("religion", "ReligionProf", "Religion"),
        ("sleight_of_hand", "SleightOfHandProf", "SleightofHand"),
        ("stealth", "StealthProf", "Stealth"),
        ("survival", "SurvivalProf", "Survival"),
    ]
    for sk_key, prof_field, _val_field in skill_pdf_map:
        p_raw = _lookup(fields, prof_field).upper()
        prof_lvl = 0
        if p_raw in ("E", "2", "EXPERTISE"):
            prof_lvl = 2
        elif p_raw in ("P", "1", "YES", "ON", "✓"):
            prof_lvl = 1
        sheet["skills"][sk_key] = {"prof": prof_lvl, "override": None}

    # Attacks / Weapons (Wpn Name, Wpn Name 2..6)
    attacks: list[dict[str, Any]] = []
    for idx in range(1, 7):
        w_name = _lookup(fields, "Wpn Name" if idx == 1 else f"Wpn Name {idx}")
        if not w_name:
            continue
        w_atk = _lookup(fields, f"Wpn{idx} AtkBonus", f"Wpn{idx} AtkBonus ", f"Wpn{idx} AtkBonus  ")
        w_dmg = _lookup(fields, f"Wpn{idx} Damage", f"Wpn{idx} Damage ")
        w_notes = _lookup(fields, f"Wpn Notes {idx}")
        attacks.append(
            {
                "id": new_id("atk"),
                "name": w_name,
                "bonus": w_atk or "+0",
                "damage": w_dmg or "",
                "notes": w_notes,
            }
        )
    if attacks:
        sheet["attacks"] = attacks

    # Currency
    for coin in ("cp", "sp", "ep", "gp", "pp"):
        sheet["currency"][coin] = max(0, _int_from(_lookup(fields, coin.upper(), coin), 0))

    # Equipment / Inventory (Eq Name0..40)
    inventory: list[dict[str, Any]] = []
    for i in range(0, 45):
        eq_name = _lookup(fields, f"Eq Name{i}")
        if not eq_name:
            continue
        qty = max(1, _int_from(_lookup(fields, f"Eq Qty{i}"), 1))
        total_wt = max(0.0, _float_from(_lookup(fields, f"Eq Weight{i}"), 0.0))
        unit_wt = round(total_wt / qty, 2) if qty > 0 else total_wt
        inventory.append(
            {
                "id": new_id("itm"),
                "name": eq_name,
                "qty": qty,
                "weight": unit_wt,
                "category": _guess_item_category(eq_name),
                "rarity": "Uncommon" if "+1" in eq_name or "+2" in eq_name else "Common",
                "description": "",
                "unidentified": False,
            }
        )
    if inventory:
        sheet["inventory"] = inventory

    # Spellcasting header & Spell Slots
    sc_ab = _lookup(fields, "spellCastingAbility0", "SpellcastingAbility").lower()
    if sc_ab in ("int", "wis", "cha"):
        sheet["spellcasting"]["ability"] = sc_ab
    sheet["spellcasting"]["save_dc"] = _lookup(fields, "spellSaveDC0", "SpellSaveDC")
    sheet["spellcasting"]["attack_bonus"] = _lookup(fields, "spellAtkBonus0", "SpellAtkBonus")

    # Reset slots before filling from PDF
    for lvl in range(1, 10):
        sheet["spellcasting"]["slots"][str(lvl)] = {"max": 0, "used": 0}

    # Parse spellHeaderN / spellSlotHeaderN (e.g. "=== 1st LEVEL ===" -> "3 Slots OOO")
    header_levels: dict[int, int] = {}
    for h_idx in range(0, 12):
        hdr = _lookup(fields, f"spellHeader{h_idx}")
        slot_hdr = _lookup(fields, f"spellSlotHeader{h_idx}")
        if hdr:
            m_lvl = re.search(r"(\d+)(?:st|nd|rd|th)\s+LEVEL", hdr, re.I)
            if m_lvl:
                lvl_num = int(m_lvl.group(1))
                header_levels[h_idx] = lvl_num
                if slot_hdr and 1 <= lvl_num <= 9:
                    m_sl = re.search(r"(\d+)\s+Slot", slot_hdr, re.I)
                    if m_sl:
                        sheet["spellcasting"]["slots"][str(lvl_num)]["max"] = int(m_sl.group(1))

    # Extract spells (spellName0..9 and SpellName10..49)
    spells: list[dict[str, Any]] = []
    seen_spells: set[str] = set()
    default_spell_lvl = min(header_levels.values()) if header_levels else 1
    for i in range(0, 50):
        s_name = _lookup(fields, f"spellName{i}", f"SpellName{i}")
        if not s_name:
            continue
        s_src = _lookup(fields, f"spellSource{i}", f"SpellSource{i}")
        dedup_key = s_name.strip().lower()
        if dedup_key in seen_spells:
            continue
        seen_spells.add(dedup_key)

        s_prep_raw = _lookup(fields, f"spellPrepared{i}", f"SpellPrepared{i}").upper()
        s_time = _lookup(fields, f"spellCastingTime{i}", f"SpellCastingTime{i}")
        s_range = _lookup(fields, f"spellRange{i}", f"SpellRange{i}")
        s_save = _lookup(fields, f"spellSaveHit{i}", f"SpellSaveHit{i}")
        s_notes = _lookup(fields, f"spellNotes{i}", f"SpellNotes{i}")
        note_parts = [p for p in (s_time, s_range, s_save if s_save != "--" else "", s_notes) if p]
        lvl_guess = 0 if "cantrip" in s_src.lower() or "at will" in s_notes.lower() else default_spell_lvl

        spells.append(
            {
                "id": new_id("sp"),
                "name": s_name,
                "level": lvl_guess,
                "prepared": s_prep_raw in ("P", "O", "YES", "1", "✓") or True,
                "notes": " · ".join(note_parts),
            }
        )
    sheet["spellcasting"]["spells"] = spells

    # Features, Actions, Proficiencies & Notes
    feat_parts: list[str] = []
    for k in ("Actions1", "Actions2", "FeaturesTraits1", "FeaturesTraits2", "FeaturesTraits3", "FeaturesTraits4"):
        txt = _lookup(fields, k)
        if txt:
            feat_parts.append(txt)
    sheet["features"] = "\n\n".join(feat_parts).strip()

    prof_parts = [p for p in (_lookup(fields, "ProficienciesLang"), _lookup(fields, "AdditionalSenses"), _lookup(fields, "Defenses")) if p]
    sheet["proficiencies"] = "\n\n".join(prof_parts).strip()

    note_parts = []
    pt = _lookup(fields, "PersonalityTraits", "PersonalityTraits ")
    if pt:
        note_parts.append(f"Personality: {pt}")
    faith = _lookup(fields, "FAITH")
    if faith:
        note_parts.append(f"Faith: {faith}")
    sheet["notes"] = "\n".join(note_parts).strip()

    return clamp_basic_sheet_rules(sheet)


def _guess_item_category(name: str) -> str:
    low = name.lower()
    if any(w in low for w in ("sword", "rapier", "javelin", "axe", "bow", "dagger", "mace", "spear", "staff")):
        return "Weapon"
    if any(w in low for w in ("mail", "plate", "shield", "armor", "leather", "helm")):
        return "Armor"
    if any(w in low for w in ("potion", "water", "ration", "scroll", "bomb")):
        return "Consumable"
    return "Gear"
