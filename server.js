'use strict';
/*
 * Thợ Mỏ Vàng — server độc lập, KHÔNG dùng thư viện ngoài.
 * Chạy: node server.js   (cổng: process.env.PORT, mặc định 3000)
 * Dữ liệu: nếu có biến môi trường DATABASE_URL -> lưu vào Neon Postgres (bảng game_state,
 *   qua Neon HTTP API bằng fetch thuần) để không mất dữ liệu khi host miễn phí (Render Free)
 *   xoá filesystem lúc khởi động lại. Không có DATABASE_URL -> lưu file data.json cùng
 *   thư mục như trước (ghi an toàn: file tạm + rename).
 * Mã chủ game: biến môi trường OWNER_KEY (không đặt = khoá luôn các endpoint chủ game).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const OWNER_KEY = process.env.OWNER_KEY || ''; // rỗng = khoá luôn endpoint chủ game (không còn mã mặc định trong code)
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : __dirname;

/* ---------------- Thông số game (đã chốt, không tự ý đổi) ---------------- */
const START_GOLD = 50000;           // quà tân thủ (giảm từ 300.000 — cân bằng lại 2026-11-24)
const START_GEMS = 1500;            // quà tân thủ
const BASE_RATE = 1.9;              // Lv.1 = 1.9 + 0.1*1 = 2.0 vàng/giây (giảm từ 6.0 — cân bằng lại 2026-11-24)
const RATE_PER_LEVEL = 0.1;
const UPGRADE_COST_GEMS = 2000;     // nâng cấp thợ: phẳng 2.000 KC/cấp (giảm từ 5.000 ngày 2026-11-25 cho khớp kinh tế sau cân bằng; client hiển thị, trừ KC qua /api/save có kiểm tra)
const EXCHANGE_RATE = 150;          // 150 vàng = 1 kim cương (một chiều vàng -> KC; Kien tăng 125→150 ngày 28/11/2026 để KC khan hơn, ép xem ads)
const WITHDRAW_RATE = 0.0005;       // 1 vàng = 0,0005 VNĐ
const WITHDRAW_MIN_GOLD = 4000000;  // tối thiểu 4.000.000 vàng
const WITHDRAW_WEEKLY_CAP_GOLD = 20000000; // trần rút mỗi người mỗi TUẦN (mốc 00:00 thứ Hai giờ VN) = 10.000đ/tuần — Kien chốt 2026-11-29 để tiền trả thưởng không bao giờ vượt dòng tiền; kèm lịch trả thưởng cố định vào thứ Hai hằng tuần
const SESSION_SECONDS = 4 * 3600;   // phiên đào 4 giờ
const OFFLINE_CAP_SECONDS = 6 * 3600; // trần offline 6 giờ (giảm từ 8 giờ — cân bằng lại 2026-11-24)
const OFFLINE_RATE = 0.25;          // offline = 25% tốc độ thường
const REFERRAL_REWARD = { gold: 50000, gems: 1000 }; // quà NGAY cho người được mời khi ghi nhận ref (tăng gấp đôi 2026-11-30 theo chốt của chủ game để kéo người chơi; nặng KC vì KC không rút thành tiền được)
const REFERRAL_INVITER_REWARD = { gold: 5000, gems: 100 }; // quà cho người mời, trả khi bạn mới tự đào đủ REF_INSTANT_EARNED
const CHANNEL_ID = '@ThoMoVangOfficial'; // kênh Telegram chính thức (phát mã quà mỗi ngày)
const CHANNEL_REWARD = { gold: 10000, gems: 200 }; // thưởng nhiệm vụ tham gia kênh — nhận 1 lần, server kiểm chứng thành viên thật qua Bot API (getChatMember; bot phải là admin của kênh)
/* ---- Rương vàng quảng cáo (2026-11-25): thưởng theo TỐC ĐỘ ĐÀO THẬT phía
 * server thay cho mức phẳng 5.000 cũ (quá nhỏ với người chơi mạnh nên họ bỏ
 * xem ads): 5 phút thu nhập (gps x 300 giây), sàn 5.000 cho người mới, trần
 * 250.000 cho cá voi. Cooldown 60 giây/lần lưu phía server (lastAdChestAt)
 * để gọi thẳng endpoint cũng không farm được. ---- */
const AD_CHEST_SECONDS = 300;
const AD_CHEST_MIN = 5000;
const AD_CHEST_CAP = 50000; // hạ từ 250.000 ngày 30/11/2026 (Kien chốt): 1 lượt ads chỉ thu ~15đ mà trần cũ đẻ tới 125đ nợ rút ở người chơi mạnh
const AD_CHEST_COOLDOWN_MS = 60000;
const AD_CHEST_DAILY_MAX = 15;  // trần rương vàng/ngày VN (vá 2026-11-27 — trước đây KHÔNG có trần ngày, chỉ cooldown 60s nên farm được)
const AD_GEMS_REWARD = 120;     // KC miễn phí mỗi lượt xem ads — server cấp từ 2026-11-27 (trước đây client tự cộng qua save)
const AD_GEMS_DAILY_MAX = 10;   // trần lượt nhận KC ads/ngày VN
const AD_TICKET_DAILY_MAX = 3;  // vé đột kích ads: +1 lượt đánh hôm nay/lượt xem, trần/ngày VN (1.6.25 — thưởng không rút thành tiền được)
const AD_SHIELD_DAILY_MAX = 2;  // khiên ads: +2 giờ khiên/lượt xem, trần/ngày VN (1.6.25)
const AD_SHIELD_MS = 2 * 3600e3;
const AD_TASK_REWARD_GEMS = 150; // KC thưởng mỗi nhiệm vụ AdsGram hoàn thành (1.6.26) — KC không rút thành tiền được
const AD_TASK_DAILY_MAX = 5;     // trần nhiệm vụ ads/ngày VN
const AD_OFFLINE_DAILY_MAX = 3; // trần lượt nhận ×4 thu nhập offline bằng ads/ngày VN (Kien chốt 2026-11-28 — đòn bẩy doanh thu quảng cáo)
const OFFLINE_BOOST_WINDOW_MS = 30 * 60 * 1000; // khoản ×4 offline chỉ dùng được trong 30 phút sau lần tải game đã cấp phần 25%
const MARKET_CHEST_CAP = 25000; // trần Rương vàng ở CHỢ (vá kinh tế 2026-11-28): 25.000/250 KC = tối đa 100 vàng/KC, THẤP hơn giá đổi 150 vàng/KC nên vòng lặp đổi vàng -> KC -> rương luôn LỖ; rương ADS giữ trần riêng 250.000
const SAVE_GEMS_DAILY_CAP = 2000; // trần KC/ngày cho phần KC client tự khai qua /api/save KHÔNG có vàng chống lưng (vá 2026-11-28; thừa cho điểm danh 10 + chuỗi 300 + nhiệm vụ vài trăm/ngày)
/* ---- Cấp độ NGƯỜI CHƠI (khác cấp thợ mua bằng KC): theo TỔNG VÀNG ĐÀO tích
 * lũy (totalEarned — server đã kẹp chống gian lận), cấp 1..100 (nâng từ 50
 * lên 100 ngày 2026-11-27, giữ nguyên công thức). Ngưỡng đạt
 * cấp n (n>=2) = làm tròn nghìn của 2500 x (n-1)^2.6: cấp 10 ~777.000,
 * cấp 20 ~5,3tr, cấp 30 ~15,7tr, cấp 40 ~34tr, cấp 50 ~62tr, cấp 100 ~386tr.
 * CÔNG THỨC NÀY PHẢI GIỐNG HỆT phía client (api.ts: levelThreshold). ---- */
const PLAYER_LEVEL_MAX = 100;
function levelThreshold(n) {
  return Math.round(2500 * Math.pow(n - 1, 2.6) / 1000) * 1000;
}
function playerLevelOf(totalEarned) {
  const te = Number(totalEarned) || 0;
  let lv = 1;
  for (let n = 2; n <= PLAYER_LEVEL_MAX; n++) {
    if (te >= levelThreshold(n)) lv = n; else break;
  }
  return lv;
}
/* ---------------- PvP ĐỘT KÍCH MỎ (hằng số + hàm phụ) ---------------- */
const RAID_DAILY_MAX = 15;             // lượt tấn công miễn phí mỗi ngày (theo ngày giờ VN) — 5 -> 10 -> 15 (Kien chốt 15 ngày 2026-11-26 sau sự cố nút vé khuất)
const RAID_SHIELD_MS = 4 * 3600e3;     // khiên 4 giờ sau khi bị cướp thành công
const RAID_MIN_TARGET_GOLD = 50000;    // đối thủ phải có ít nhất chừng này vàng mới bị nhắm
const RAID_TARGET_GOLD_TIER2 = 20000;  // bậc nới lỏng 2 khi hồ cạn: hạ sàn vàng của đối thủ
const RAID_TARGET_GOLD_TIER3 = 5000;   // bậc nới lỏng cuối: sàn tối thiểu để đòn cướp còn có vàng mà lấy (attack chặn < 1.000)
const RAID_MIN_TARGET_EARNED = 100000; // tân thủ (tổng đào < 100.000) được miễn đột kích
const RAID_STEAL_PCT = 0.05;           // cướp tối đa 5% số dư đối thủ
const RAID_STEAL_CAP = 2000000;        // trần vàng cướp được trong 1 lượt
const RAID_NPC_ID = 'npc_mo_vo_chu';   // id đặc biệt trong pending: mỏ NPC dự phòng khi hồ người thật cạn
const RAID_NPC_STEAL_SECS = 120;       // thắng NPC nhận vàng = gps của mình x 120 giây
const RAID_NPC_STEAL_MIN = 2000;       // sàn như ô vàng nhỏ của vòng quay đảo
const RAID_NPC_STEAL_CAP = 50000;      // trần ngang rương ads (bản 1.6.24)
const RAID_PAIR_COOLDOWN_MS = 24 * 3600e3; // không tấn công lại cùng 1 người trong 24h; cũng là hạn phản công
function vnDateOf(now) { return new Date(now + 7 * 3600e3).toISOString().slice(0, 10); }
/* Bộ đếm ads theo NGÀY VN (rương vàng + KC miễn phí): tự reset khi sang
 * ngày mới; người chơi cũ chưa có field thì khởi tạo tại chỗ. */
function adDailyOf(p, now) {
  const today = vnDateOf(now);
  if (p.adChestDay !== today) { p.adChestDay = today; p.adChestCount = 0; }
  if (p.adGemsDay !== today) { p.adGemsDay = today; p.adGemsCount = 0; }
  if (p.adOfflineDay !== today) { p.adOfflineDay = today; p.adOfflineCount = 0; }
  if (p.adTicketDay !== today) { p.adTicketDay = today; p.adTicketCount = 0; }
  if (p.adShieldDay !== today) { p.adShieldDay = today; p.adShieldCount = 0; }
  if (p.adTaskDay !== today) { p.adTaskDay = today; p.adTaskCount = 0; }
  if (!Number.isFinite(p.adChestCount)) p.adChestCount = 0;
  if (!Number.isFinite(p.adGemsCount)) p.adGemsCount = 0;
  if (!Number.isFinite(p.adOfflineCount)) p.adOfflineCount = 0;
  if (!Number.isFinite(p.adTicketCount)) p.adTicketCount = 0;
  if (!Number.isFinite(p.adShieldCount)) p.adShieldCount = 0;
  if (!Number.isFinite(p.adTaskCount)) p.adTaskCount = 0;
  return p;
}
/* Bộ đếm KC client tự khai qua /api/save theo NGÀY VN (vá kinh tế
 * 2026-11-28): trần SAVE_GEMS_DAILY_CAP cho phần KC không có vàng chống
 * lưng; tự reset khi sang ngày mới, khởi tạo tại chỗ cho người chơi cũ. */
function gemsDailyOf(p, now) {
  const today = vnDateOf(now);
  if (p.gemsDay !== today) { p.gemsDay = today; p.gemsClaimed = 0; }
  if (!Number.isFinite(p.gemsClaimed)) p.gemsClaimed = 0;
  return p;
}
function raidStateOf(p, now) {
  if (!p.raid || typeof p.raid !== 'object') p.raid = { date: '', used: 0, shieldUntil: 0, pending: null, log: [] };
  if (!Array.isArray(p.raid.log)) p.raid.log = [];
  if (!p.raid.stats || typeof p.raid.stats !== 'object') p.raid.stats = { atk: 0, atkWin: 0, stolen: 0, def: 0, defWin: 0, lost: 0, rev: 0, revWin: 0 };
  if (!Number.isFinite(p.raid.bonus)) p.raid.bonus = 0; // lượt đột kích cộng thêm (vé đột kích chợ + ô vòng quay) — reset theo ngày
  const today = vnDateOf(now);
  if (p.raid.date !== today) { p.raid.date = today; p.raid.used = 0; p.raid.bonus = 0; }
  return p.raid;
}
function raidPowerOf(p) {
  const extras = extrasOf(p.tasks);
  const clickLevel = extras && Number.isFinite(extras.clickLevel) ? Math.min(500, Math.max(1, Math.floor(extras.clickLevel))) : 1;
  return { gps: gpsOf(p), tap: clickLevel };
}
function playerDisplayName(p) {
  return (typeof p.displayName === 'string' && p.displayName) || ('Thợ mỏ #' + String(p.referralCode || p.playerId || '????').slice(-4).toUpperCase());
}
function raidLogPush(p, entry) {
  raidStateOf(p, entry.t);
  p.raid.log.unshift(entry);
  if (p.raid.log.length > 20) p.raid.log.length = 20;
}
function publicRaidLog(p, now) {
  return (p.raid.log || []).map((e) => ({
    id: e.id, t: e.t, kind: e.kind, win: !!e.win, gold: e.gold || 0, name: e.name || 'Thợ mỏ',
    canRevenge: e.kind === 'defense' && !e.win && !e.revengeUsed && (now - e.t) < RAID_PAIR_COOLDOWN_MS,
  }));
}
function raidInfoFor(p, now) {
  const r = raidStateOf(p, now);
  return {
    // SỬA 2026-11-28 (Kien báo hiển thị sai lượt đột kích): công thức cũ
    // max(0, 15 - used) + bonus ĐẾM TRÙNG bonus khi used vượt 15 — vd dùng
    // 17 lượt với bonus 2 vẫn báo "còn 2" trong khi server đã chặn đánh.
    // Đúng phải là max(0, 15 + bonus - used); attacksMax cũng cộng bonus
    // để chip "Lượt hôm nay: x/y" không hiện kiểu 16/15.
    attacksLeft: Math.max(0, RAID_DAILY_MAX + (r.bonus || 0) - r.used),
    attacksMax: RAID_DAILY_MAX + (r.bonus || 0),
    shieldUntil: r.shieldUntil || 0,
    shieldActive: (r.shieldUntil || 0) > now,
    // Lượt ads miễn phí còn lại hôm nay (chỉ đọc — bộ đếm thật nằm ở adDailyOf):
    adTicketLeft: Math.max(0, AD_TICKET_DAILY_MAX - (p.adTicketDay === vnDateOf(now) ? (p.adTicketCount || 0) : 0)),
    adShieldLeft: Math.max(0, AD_SHIELD_DAILY_MAX - (p.adShieldDay === vnDateOf(now) ? (p.adShieldCount || 0) : 0)),
    log: publicRaidLog(p, now),
    stats: { ...r.stats }, // thành tích PvP trọn đời (cho bảng Chỉ số nhân vật)
  };
}
// Tung xúc xắc 1 trận: điểm tấn công = sản lượng 10 giây + chạm x sức chạm;
// phòng thủ được +15% lợi thế sân nhà + lính gác. Xác suất thắng kẹp 15–90%.
function resolveRaid(attacker, target, tapsRaw) {
  const taps = Math.max(0, Math.min(100, Math.floor(Number(tapsRaw) || 0)));
  const ap = raidPowerOf(attacker);
  const dp = raidPowerOf(target);
  const atkScore = ap.gps * 10 + taps * ap.tap;
  const defScore = dp.gps * 10 * 1.15 + 20 * dp.tap;
  const prob = Math.min(0.9, Math.max(0.15, atkScore / Math.max(1, atkScore + defScore)));
  const win = Math.random() < prob;
  let steal = 0;
  if (win) {
    steal = Math.floor(Math.min(RAID_STEAL_PCT * (target.gold || 0), 0.02 * (attacker.totalEarned || 0) + 50000, RAID_STEAL_CAP));
    steal = Math.max(0, Math.min(steal, Math.floor(target.gold || 0)));
  }
  return { win, steal, prob };
}
function npcStealOf(gps) {
  return Math.floor(Math.min(RAID_NPC_STEAL_CAP, Math.max(RAID_NPC_STEAL_MIN, (gps || 0) * RAID_NPC_STEAL_SECS)));
}
// Trận với mỏ NPC dự phòng: cùng công thức điểm/xác suất như resolveRaid, đối
// thủ là mỏ ảo có gps lưu sẵn trong pending lúc scout (x0,7–1,3 gps của người
// tấn công), lính gác tap = 1. Thắng nhận vàng HỆ THỐNG theo gps của mình —
// không người chơi nào bị trừ vàng.
function resolveNpcRaid(attacker, npcGps, tapsRaw) {
  const taps = Math.max(0, Math.min(100, Math.floor(Number(tapsRaw) || 0)));
  const ap = raidPowerOf(attacker);
  const atkScore = ap.gps * 10 + taps * ap.tap;
  const defScore = (npcGps || 2) * 10 * 1.15 + 20;
  const prob = Math.min(0.9, Math.max(0.15, atkScore / Math.max(1, atkScore + defScore)));
  const win = Math.random() < prob;
  const steal = win ? npcStealOf(ap.gps) : 0;
  return { win, steal, prob };
}
/* ---------------- BOT NGƯỜI CHƠI GIẢ (Kien chốt 2026-12-01) ----------------
 * 10 tài khoản bot là PLAYER RECORD THẬT trong data.players (cờ bot: true,
 * chỉ server thấy): server tự "nuôi" bằng tick 10 phút — cộng vàng + tổng
 * đào theo gps thật của đội thợ x hệ số hoạt động (như người chơi bán thời
 * gian), chặn bởi trần vàng/trần tổng đào riêng từng con để bot mãi ở nhóm
 * giữa BXH, không bao giờ giành top của người thật. Mục đích: hồ đột kích
 * luôn có đối thủ (thay cảnh hồ cạn vì người thật bật khiên hết) + BXH
 * trông đông vui. Bot KHÔNG tự làm gì khác: không gieo vườn/xây đảo (không
 * vào bảng đua tuần), không rút tiền, không nhập mã, không ref. Bị đột kích
 * thì chịu luật chung như người thật (mất vàng, khiên nạn nhân 4h), vàng
 * đào lại dần qua tick. Người thắng bot lấy vàng từ số dư bot — bị chặn
 * bởi công thức cướp + 15 lượt/ngày sẵn có, như Mỏ Vô Chủ nhưng "có hồn". */
const BOT_TICK_MS = Math.max(1000, Math.floor(Number(process.env.TMV_BOT_TICK_MS) || 10 * 60e3));
const BOT_TICK_MAX_CATCHUP_SEC = 6 * 3600; // sau thời gian server tắt dài, tick chỉ bù tối đa 6h (như trần offline)
const BOTS = [
  { id: 'bot_hungdv',     name: 'Hùng Đào Vàng',      minerLevel: 10, miners: { may_khoan: 3 },                          gold0: 200000,  earned0: 300000,  goldCap: 500000,  earnedCap: 6000000,  activity: 0.30, clickLevel: 40 },
  { id: 'bot_tuananh98',  name: 'Tuấn Anh 98',        minerLevel: 10, miners: { may_xuc: 1, doi_dao: 1 },                gold0: 350000,  earned0: 650000,  goldCap: 800000,  earnedCap: 10000000, activity: 0.28, clickLevel: 60 },
  { id: 'bot_bena',       name: 'Bé Na Đào Mỏ',       minerLevel: 20, miners: { may_xuc: 1, may_khoan: 2, doi_dao: 4 }, gold0: 500000,  earned0: 1200000, goldCap: 1100000, earnedCap: 16000000, activity: 0.32, clickLevel: 90 },
  { id: 'bot_anhbay',     name: 'Anh Bảy Thợ Mỏ',     minerLevel: 20, miners: { may_xuc: 2, may_khoan: 1 },              gold0: 700000,  earned0: 2100000, goldCap: 1500000, earnedCap: 22000000, activity: 0.26, clickLevel: 110 },
  { id: 'bot_khanhly',    name: 'Khánh Ly',           minerLevel: 30, miners: { may_xuc: 2, may_khoan: 4, doi_dao: 3 }, gold0: 900000,  earned0: 3600000, goldCap: 1900000, earnedCap: 30000000, activity: 0.30, clickLevel: 150 },
  { id: 'bot_ducanh',     name: 'Đức Anh Pro',        minerLevel: 30, miners: { gian_khoan: 1, may_khoan: 1 },           gold0: 1200000, earned0: 5200000, goldCap: 2400000, earnedCap: 38000000, activity: 0.24, clickLevel: 180 },
  { id: 'bot_huyenthoai', name: 'Thợ Mỏ Huyền Thoại', minerLevel: 40, miners: { gian_khoan: 1, may_xuc: 1, may_khoan: 1 }, gold0: 1500000, earned0: 8500000, goldCap: 3000000, earnedCap: 48000000, activity: 0.27, clickLevel: 220 },
  { id: 'bot_vanteo',     name: 'Văn Tèo 2005',       minerLevel: 40, miners: { gian_khoan: 1, may_xuc: 2, may_khoan: 3 }, gold0: 1800000, earned0: 12000000, goldCap: 3400000, earnedCap: 55000000, activity: 0.22, clickLevel: 260 },
  { id: 'bot_ngocanh',    name: 'Ngọc Ánh Đào Vàng',  minerLevel: 50, miners: { gian_khoan: 2, may_xuc: 1 },              gold0: 2200000, earned0: 18000000, goldCap: 4000000, earnedCap: 62000000, activity: 0.25, clickLevel: 320 },
  { id: 'bot_chienthan',  name: 'Chiến Thần Đào Mỏ',  minerLevel: 50, miners: { gian_khoan: 2, may_xuc: 3, may_khoan: 3 }, gold0: 3000000, earned0: 25000000, goldCap: 5000000, earnedCap: 70000000, activity: 0.20, clickLevel: 380 },
];
function seedBots(now) {
  let changed = false;
  for (const def of BOTS) {
    const existing = data.players[def.id];
    if (existing) {
      // Bản ghi đã có (từ lần boot trước): chỉ vá cờ/cấu hình nếu thiếu,
      // KHÔNG reset số dư — bot bị cướp bao nhiêu thì đang có bấy nhiêu.
      if (!existing.bot) { existing.bot = true; changed = true; }
      if (!existing.botCfg) {
        existing.botCfg = { activity: def.activity, goldCap: def.goldCap, earnedCap: def.earnedCap };
        existing.botTickAt = now;
        changed = true;
      }
      continue;
    }
    const p = newSave(def.id, now);
    p.displayName = def.name;
    p.gold = def.gold0;
    p._clientGold = def.gold0;
    p.gems = 0;
    p._clientGems = 0;
    p.totalEarned = def.earned0;
    p.minerLevel = def.minerLevel;
    p.miners = { ...def.miners };
    p.tasks = { date: null, progress: { __tmv: JSON.stringify({ clickLevel: def.clickLevel }) }, claimed: [] };
    p.bot = true;
    p.botCfg = { activity: def.activity, goldCap: def.goldCap, earnedCap: def.earnedCap };
    p.botTickAt = now;
    p.lastSeen = now;
    data.players[def.id] = p;
    changed = true;
  }
  return changed;
}
function botTick(now) {
  let changed = false;
  for (const def of BOTS) {
    const p = data.players[def.id];
    if (!p || !p.bot) continue;
    const cfg = p.botCfg || def;
    const last = Number(p.botTickAt) || now;
    const elapsedSec = Math.min(Math.max(0, (now - last) / 1000), BOT_TICK_MAX_CATCHUP_SEC);
    p.botTickAt = now;
    p.lastSeen = now;
    if (elapsedSec <= 0) continue;
    const gain = Math.floor(gpsOf(p) * elapsedSec * (cfg.activity || 0.25) * (0.8 + Math.random() * 0.4));
    if (gain > 0) {
      p.gold = Math.min(cfg.goldCap, (p.gold || 0) + gain);
      p.totalEarned = Math.min(cfg.earnedCap, (p.totalEarned || 0) + gain);
      p._clientGold = p.gold;
      changed = true;
    }
  }
  if (changed) persist();
}
/* ---------------- ĐẢO VÀNG + VÒNG QUAY (mini game kiểu Pirate Kings) ----------------
 * Vòng quay do SERVER tung (client chỉ chạy hoạt ảnh theo ô server trả),
 * lượt quay giới hạn theo ngày; vàng thưởng theo gps thật + trần như rương
 * ads. Xây đảo là BỂ CHỨA VÀNG: 5 công trình x 5 cấp, xong đảo n thì qua
 * đảo n+1 với giá x3,5 — vàng tiêu vào đảo cạnh tranh với rút tiền. Ô "Cướp
 * vàng" dùng chung luật đột kích (log + quyền phản công + khiên nạn nhân);
 * ô "Phá đảo" trừ 1 cấp công trình của đối thủ — khiên đột kích chặn cả hai. */
const WHEEL_FREE_SPINS = 3;        // lượt quay free cấp mỗi ngày (giờ VN)
const WHEEL_AD_SPINS_MAX = 5;      // tối đa lượt quay kiếm thêm bằng ads mỗi ngày
const WHEEL_SPIN_CAP = 20;         // trần lượt quay tích lũy được
/* ---- Chợ vật phẩm (hệ thống bán bằng KC — Kien chốt 2026-11-26) ----
 * Giá KC do server giữ; túi đồ (inv) lưu phía server. Mua = trừ KC + cộng
 * túi; Dùng = trừ túi + áp hiệu ứng tại server (khiên/vé quay/vé đột kích/
 * rương vàng), riêng x2 thu nhập trả số phút về cho client áp vào
 * boostUntil (vốn là cơ chế phía client như boost xem ads). */
const MARKET_ITEMS = {
  shield4: { price: 150, goldSecs: 600 },     // khiên bảo vệ mỏ 4 giờ
  shield24: { price: 600, goldSecs: 3000 },   // khiên bảo vệ mỏ 24 giờ
  raid_ticket: { price: 100, goldSecs: 400 }, // +1 lượt đột kích trong ngày
  spin_ticket: { price: 120, goldSecs: 500 }, // +1 lượt quay Đảo Vàng
  boost30: { price: 300, goldSecs: 2400 },    // x2 thu nhập 30 phút — giá KC 300 (Kien tăng 200→300, 28/11); giá vàng gps x 2400s > vàng kiếm thêm tối đa gps x 1800s nên mua bằng vàng luôn là LỖ vàng ròng (chống arbitrage)
  gold_chest: { price: 250 },  // mở ra vàng = gps x 300 giây (sàn 5.000, trần 250.000 — như rương ads); CHỈ bán bằng KC (bán bằng vàng = vòng tròn vô nghĩa)
};
/* Chợ Vàng (2026-11-28, Kien chốt): 5 món trên còn mua được bằng VÀNG, giá =
 * gps thật của người mua x goldSecs giây thu nhập (làm tròn trăm, sàn 500) —
 * người đào nhanh trả đắt, người mới vẫn mua nổi; vàng bị ĐỐT khỏi lưu thông
 * (sink chống lạm phát). Server là nguồn sự thật: giá tính lại tại lúc mua. */
const GOLD_PRICE_MIN = 500;
function goldPriceOf(item, gps) {
  if (!item || !item.goldSecs) return 0;
  return Math.max(GOLD_PRICE_MIN, Math.round((gps * item.goldSecs) / 100) * 100);
}
function totalGpsOf(p) {
  return gpsOf(p);
}
function invOf(p) {
  if (!p.inv || typeof p.inv !== 'object') p.inv = {};
  return p.inv;
}
/* ---- Quỹ Đầu Tư Thợ Mỏ (Kien chốt 2026-11-28, bản an toàn) ----
 * Người chơi GỬI VÀNG vào quỹ, khóa đủ kỳ hạn thì nhận lại NGUYÊN GỐC +
 * lãi trả bằng KC (+ 1 vé quay ở gói cao nhất). Cố ý KHÔNG trả lãi bằng
 * vàng và KHÔNG bán gói x2 tốc độ: lãi KC không rút thành tiền mặt được
 * nên không đẻ thêm nợ rút tiền; vàng gửi bị khóa khỏi lưu thông trong
 * kỳ hạn = sink chống lạm phát mềm. Điều khoản (số vàng/kỳ hạn/lãi) được
 * CHỤP LẠI vào từng khoản gửi lúc gửi — sửa bảng giá sau này không ảnh
 * hưởng khoản đang chạy. Trạng thái lưu phía server (p.fund), client
 * không khai được; không rút trước hạn. */
const FUND_TIERS = {
  dong: { amount: 200000, days: 3, kc: 200 },
  bac: { amount: 1000000, days: 7, kc: 1200 },
  vang: { amount: 5000000, days: 7, kc: 6000, item: 'spin_ticket' },
};
const FUND_MAX_ACTIVE = 3; // tối đa khoản gửi đang chạy cùng lúc mỗi người
function fundStateOf(p) {
  if (!p.fund || typeof p.fund !== 'object') p.fund = { deposits: [] };
  if (!Array.isArray(p.fund.deposits)) p.fund.deposits = [];
  p.fund.deposits = p.fund.deposits.filter((d) => d && Number.isFinite(d.amount) && Number.isFinite(d.matureAt));
  return p.fund;
}
function fundInfoFor(p, now) {
  const f = fundStateOf(p);
  return {
    tiers: FUND_TIERS,
    maxActive: FUND_MAX_ACTIVE,
    serverNow: now,
    deposits: f.deposits.map((d) => ({
      id: d.id, tierId: d.tierId, amount: d.amount, kc: d.kc, item: d.item || null,
      startAt: d.startAt, matureAt: d.matureAt, matured: now >= d.matureAt,
    })),
  };
}
/* Khung ảnh đại diện: mở khóa theo CẤP NGƯỜI CHƠI (playerLevelOf) hoặc
 * mua đứt bằng KC ở Chợ. Danh sách ĐÃ MUA lưu ở p.framesOwned; khung mở
 * bằng cấp tính động nên không cần lưu. Khung đang đeo (frameId) là thẩm
 * mỹ phía client (extras __tmv) — server chỉ quản quyền sở hữu. */
const FRAMES = {
  vang: { price: 800, level: 20 },      // Vàng Hoàng Gia
  ngoc: { price: 1500, level: 30 },     // Ngọc Lục Bảo
  neon: { price: 2500, level: 40 },     // Neon Cyber
  cauvong: { price: 4000, level: 50 },  // Cầu Vồng Huyền Thoại
  hackim: { price: 7000, level: 60 },   // Hắc Kim Vương Giả (2026-11-27)
  hoadiem: { price: 12000, level: 80 }, // Hỏa Diệm Thần (2026-11-27)
  thienha: { price: 20000, level: 100 },// Thiên Hà Vô Cực (2026-11-27)
};
function framesOwnedOf(p) {
  const owned = new Set(Array.isArray(p.framesOwned) ? p.framesOwned : []);
  const lvl = playerLevelOf(p.totalEarned || 0);
  for (const [id, f] of Object.entries(FRAMES)) if (lvl >= f.level) owned.add(id);
  return [...owned];
}
// Trưng bày công khai cho bảng xếp hạng: khung + nhân vật người chơi ĐANG
// ĐEO (lưu ở extras __tmv). Khung chỉ lộ khi người đó thật sự sở hữu (đã
// mua hoặc đủ cấp mở khóa) — client khai khống frameId cũng không hiện.
/* Name tag (bảng tên) 10 cấp: mua đứt bằng KC ở Cửa Hàng — KHÔNG mở theo
 * cấp độ (Kien chốt 2026-12-01). Cấp 1 'go' miễn phí, ai cũng có sẵn.
 * Danh sách ĐÃ MUA lưu ở p.nametagsOwned; tag đang đeo (nametagId) là thẩm
 * mỹ phía client (extras __tmv) — server chỉ quản quyền sở hữu, giống khung. */
const NAMETAGS = {
  go: { price: 0 },             // Gỗ — mặc định
  dong: { price: 300 },         // Đồng
  sat: { price: 600 },          // Sắt
  bac: { price: 1000 },         // Bạc
  vang: { price: 1800 },        // Vàng
  ngoc: { price: 3000 },        // Ngọc
  neon: { price: 5000 },        // Neon
  cauvong: { price: 8000 },     // Cầu Vồng
  hackim: { price: 13000 },     // Hắc Kim
  thanthoai: { price: 20000 },  // Thần Thoại
};
function nametagsOwnedOf(p) {
  const owned = new Set(Array.isArray(p.nametagsOwned) ? p.nametagsOwned : []);
  owned.add('go');
  return [...owned].filter((id) => NAMETAGS[id]);
}
function publicShowcaseOf(p) {
  const extras = extrasOf(p.tasks);
  let frame = null;
  if (extras && typeof extras.frameId === 'string' && FRAMES[extras.frameId] && framesOwnedOf(p).includes(extras.frameId)) {
    frame = extras.frameId;
  }
  let nametag = null;
  if (extras && typeof extras.nametagId === 'string' && NAMETAGS[extras.nametagId] && nametagsOwnedOf(p).includes(extras.nametagId)) {
    nametag = extras.nametagId;
  }
  const avatar = extras && typeof extras.avatarId === 'string' && /^[a-z0-9-]{1,20}$/.test(extras.avatarId) ? extras.avatarId : null;
  return { frame, avatar, nametag };
}
// Thứ tự ô trên vòng quay — client (App.tsx WHEEL_SEGMENTS) PHẢI giữ đúng thứ tự này.
const WHEEL_SEGMENTS = [
  { key: 'gold_small', weight: 26 },
  { key: 'shield', weight: 12 },
  { key: 'gems_30', weight: 14 },
  { key: 'steal', weight: 11 },
  { key: 'gold_big', weight: 12 },
  { key: 'raid_ticket', weight: 10 },
  { key: 'attack', weight: 7 },
  { key: 'gems_100', weight: 5 },
  { key: 'jackpot', weight: 3 },
];
const ISLAND_BUILDINGS = [
  { name: 'Mỏ Vàng Chính', base: 5000 },
  { name: 'Lán Trại Thợ Mỏ', base: 10000 },
  { name: 'Xưởng Luyện Vàng', base: 15000 },
  { name: 'Tháp Canh', base: 23000 },
  { name: 'Bến Tàu Vàng', base: 35000 },
]; // giảm giá 2 đợt -50% ngày 2026-11-26 (chủ game chốt): đảo 1 trọn gói ~1,32tr (gốc ~4,875tr)
const ISLAND_MAX_LEVEL = 5;
function islandCost(no, b, level) { // giá nâng công trình b từ `level` lên level+1 ở đảo `no`
  return Math.round(ISLAND_BUILDINGS[b].base * (level + 1) * Math.pow(3.5, no - 1) / 1000) * 1000;
}
function islandStateOf(p) {
  if (!p.island || typeof p.island !== 'object') p.island = { no: 1, buildings: [0, 0, 0, 0, 0], log: [] };
  if (!Number.isFinite(p.island.no) || p.island.no < 1) p.island.no = 1;
  if (!Array.isArray(p.island.buildings) || p.island.buildings.length !== ISLAND_BUILDINGS.length) p.island.buildings = [0, 0, 0, 0, 0];
  p.island.buildings = p.island.buildings.map((v) => Math.max(0, Math.min(ISLAND_MAX_LEVEL, Math.floor(Number(v) || 0))));
  if (!Array.isArray(p.island.log)) p.island.log = [];
  if (!p.island.week || typeof p.island.week !== 'object') p.island.week = { key: '', score: 0, at: 0 };
  return p.island;
}
function islandTotalLevels(p) {
  return islandStateOf(p).buildings.reduce((s, v) => s + v, 0);
}
function islandLogPush(p, entry) {
  const isl = islandStateOf(p);
  isl.log.unshift(entry);
  if (isl.log.length > 20) isl.log.length = 20;
}
function wheelStateOf(p, now) {
  if (!p.wheel || typeof p.wheel !== 'object') p.wheel = { date: '', spins: 0, adUsed: 0 };
  const today = vnDateOf(now);
  if (p.wheel.date !== today) { // ngày mới (giờ VN): cấp 3 lượt free, reset lượt ads
    p.wheel.date = today;
    p.wheel.adUsed = 0;
    p.wheel.spins = Math.min(WHEEL_SPIN_CAP, Math.max(0, Math.floor(Number(p.wheel.spins) || 0)) + WHEEL_FREE_SPINS);
    return { wheel: p.wheel, rolled: true };
  }
  return { wheel: p.wheel, rolled: false };
}
function islandInfoFor(p, now) {
  const isl = islandStateOf(p);
  const { wheel } = wheelStateOf(p, now);
  const r = raidStateOf(p, now);
  return {
    spins: wheel.spins,
    adUsed: wheel.adUsed,
    adMax: WHEEL_AD_SPINS_MAX,
    islandNo: isl.no,
    buildings: [...isl.buildings],
    costs: isl.buildings.map((lvl, b) => (lvl >= ISLAND_MAX_LEVEL ? null : islandCost(isl.no, b, lvl))),
    totalLevels: isl.buildings.reduce((s, v) => s + v, 0),
    maxLevels: ISLAND_MAX_LEVEL * ISLAND_BUILDINGS.length,
    log: isl.log.slice(0, 10),
    shieldUntil: r.shieldUntil || 0,
    shieldActive: (r.shieldUntil || 0) > now,
  };
}
function fmtGoldVN(n) { return String(Math.floor(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

/* ---- VƯỜN KHOÁNG (mini game trồng khoáng sản — chủ game chốt mẫu A
 * 'Vườn tinh thể' 2026-11-30, cơ chế theo kiểu Idle Farming Empire:
 * lưới ô đất, hạt mở dần theo độ giá trị, NÂNG CẤP từng ô tăng sản lượng,
 * THUÊ THỢ VƯỜN tự thu hoạch + gieo lại) ----
 * Khoáng lớn theo THỜI GIAN THẬT phía server (plantedAt); thu hoạch nhận
 * vàng (+KC ở hạt Kim Cương). Sản lượng = (nền cố định + gps × giây có
 * TRẦN theo hạt) × hệ số cấp ô. Hạt tốn vàng trước nên vòng gieo-thu luôn
 * có chi phí; thợ vườn thu hộ chỉ được 50% sản lượng và chỉ xử lý tối đa
 * 6 giờ tích lũy mỗi lần vào vườn (như trần offline của game chính).
 * Thu hoạch KHÔNG tính vào totalEarned (như thưởng đảo) để khỏi farm cấp. */
const GARDEN_FREE_PLOTS = 6;
const GARDEN_MAX_PLOTS = 12;
const GARDEN_UNLOCK_COSTS = [50000, 150000, 400000, 1000000, 2500000, 6000000]; // ô thứ 7..12
const GARDEN_PLOT_MAX_LEVEL = 5;
const GARDEN_UPGRADE_COSTS = [20000, 80000, 250000, 800000]; // lên cấp 2..5
const GARDEN_KEEPER_COST = 50000; // thuê thợ vườn cho 1 ô (một lần, vĩnh viễn)
const GARDEN_AUTO_YIELD_MULT = 0.5; // thợ vườn thu hộ: nhận 50% sản lượng
const GARDEN_AUTO_WINDOW_MS = 6 * 3600e3; // mỗi lần vào vườn, thợ vườn chỉ dọn tối đa 6h tích lũy
const GARDEN_SEEDS = [
  { id: 'dong', name: 'Hạt Đồng', growMs: 15 * 60e3, cost: 1000, baseGold: 1000, gpsSecs: 60, gpsCap: 4000, gems: 0 },
  { id: 'bac', name: 'Hạt Bạc', growMs: 3600e3, cost: 5000, baseGold: 5000, gpsSecs: 240, gpsCap: 16000, gems: 0 },
  { id: 'vang', name: 'Hạt Vàng', growMs: 6 * 3600e3, cost: 30000, baseGold: 28000, gpsSecs: 1200, gpsCap: 80000, gems: 0 },
  { id: 'kimcuong', name: 'Hạt Kim Cương', growMs: 24 * 3600e3, cost: 150000, baseGold: 140000, gpsSecs: 4000, gpsCap: 200000, gems: 80 },
];
function gardenSeedOf(id) { return GARDEN_SEEDS.find((s) => s.id === id) || null; }
function gardenLevelMult(level) { return 1 + 0.5 * (level - 1); } // Lv1 ×1 → Lv5 ×3
// CẤP RUỘNG TOÀN VƯỜN (chủ game chốt hướng B 2026-11-30): 1 cấp chung cho
// cả vườn 1–10, nâng 1 lần là MỌI ô hưởng +30% sản lượng/cấp (cấp 10 =
// ×3,7), nhân chồng với hệ số cấp ô. Giá nâng tăng mạnh để làm chỗ đốt
// vàng dài hạn cho người chơi mạnh.
const GARDEN_FIELD_MAX_LEVEL = 10;
const GARDEN_FIELD_STEP = 0.15;
const GARDEN_FIELD_COSTS = [100000, 300000, 800000, 2000000, 5000000, 12000000, 25000000, 50000000, 100000000]; // lên cấp 2..10
function gardenFieldMult(fieldLevel) { return 1 + GARDEN_FIELD_STEP * (fieldLevel - 1); }
function gardenStateOf(p) {
  if (!p.garden || typeof p.garden !== 'object') p.garden = { unlocked: GARDEN_FREE_PLOTS, plots: [], week: { key: '', score: 0, at: 0 }, fieldLevel: 1 };
  if (!p.garden.week || typeof p.garden.week !== 'object') p.garden.week = { key: '', score: 0, at: 0 };
  if (!Number.isFinite(p.garden.fieldLevel)) p.garden.fieldLevel = 1;
  p.garden.fieldLevel = Math.max(1, Math.min(GARDEN_FIELD_MAX_LEVEL, Math.floor(p.garden.fieldLevel)));
  if (!Number.isFinite(p.garden.unlocked)) p.garden.unlocked = GARDEN_FREE_PLOTS;
  p.garden.unlocked = Math.max(GARDEN_FREE_PLOTS, Math.min(GARDEN_MAX_PLOTS, Math.floor(p.garden.unlocked)));
  if (!Array.isArray(p.garden.plots)) p.garden.plots = [];
  const plots = [];
  for (let i = 0; i < GARDEN_MAX_PLOTS; i++) {
    const raw = p.garden.plots[i];
    const pl = { seedId: null, plantedAt: 0, level: 1, auto: false };
    if (raw && typeof raw === 'object') {
      if (gardenSeedOf(raw.seedId) && Number.isFinite(raw.plantedAt) && raw.plantedAt > 0) {
        pl.seedId = raw.seedId;
        pl.plantedAt = Math.floor(raw.plantedAt);
      }
      if (Number.isFinite(raw.level)) pl.level = Math.max(1, Math.min(GARDEN_PLOT_MAX_LEVEL, Math.floor(raw.level)));
      pl.auto = raw.auto === true;
    }
    plots.push(pl);
  }
  p.garden.plots = plots;
  return p.garden;
}
function gardenYieldGold(seed, gps, level, fieldLevel = 1) {
  const base = seed.baseGold + Math.min(seed.gpsCap, Math.floor(gps * seed.gpsSecs));
  return Math.floor(base * gardenLevelMult(level) * gardenFieldMult(fieldLevel));
}
/* Thợ vườn tự thu + gieo lại cho các ô có auto: chạy lười khi người chơi
 * gọi API vườn. Mỗi ô: thu các vụ đã chín trong cửa sổ 6h tính từ vụ chín
 * đầu tiên của lần này, trừ tiền hạt để gieo lại nối tiếp (plantedAt =
 * readyAt của vụ trước, không mất thời gian chờ). Hết tiền hạt hoặc quá
 * cửa sổ thì dừng, phần chín còn lại để người chơi tự thu tay (100%). */
function gardenAutoProcess(p, now) {
  const g = gardenStateOf(p);
  const gps = totalGpsOf(p);
  let balance = p.gold || 0;
  let gold = 0, gems = 0, cycles = 0, spent = 0;
  for (let i = 0; i < g.unlocked; i++) {
    const pl = g.plots[i];
    if (!pl.auto || !pl.seedId) continue;
    const seed = gardenSeedOf(pl.seedId);
    let readyAt = pl.plantedAt + seed.growMs;
    if (readyAt > now) continue;
    const windowEnd = Math.min(now, readyAt + GARDEN_AUTO_WINDOW_MS);
    let guard = 0;
    while (readyAt <= windowEnd && guard++ < 100) {
      const yGold = Math.floor(gardenYieldGold(seed, gps, pl.level, g.fieldLevel) * GARDEN_AUTO_YIELD_MULT);
      const yGems = Math.floor(seed.gems * GARDEN_AUTO_YIELD_MULT);
      balance += yGold;
      gold += yGold;
      gems += yGems;
      cycles++;
      if (balance >= seed.cost) {
        balance -= seed.cost;
        spent += seed.cost;
        pl.plantedAt = readyAt;
        readyAt = pl.plantedAt + seed.growMs;
      } else {
        pl.seedId = null;
        pl.plantedAt = 0;
        break;
      }
    }
  }
  if (cycles > 0) {
    p.gold = balance;
    p.gems = (p.gems || 0) + gems;
    gardenRaceAddScore(p, now, gold); // điểm đua vườn: tính theo vàng thực nhận (50%)
  }
  return { gold, gems, cycles, spent };
}
function gardenInfoFor(p, now) {
  const g = gardenStateOf(p);
  const gps = totalGpsOf(p);
  return {
    unlocked: g.unlocked,
    maxPlots: GARDEN_MAX_PLOTS,
    maxLevel: GARDEN_PLOT_MAX_LEVEL,
    fieldLevel: g.fieldLevel,
    fieldMult: gardenFieldMult(g.fieldLevel),
    fieldMaxLevel: GARDEN_FIELD_MAX_LEVEL,
    fieldUpgradeCost: g.fieldLevel < GARDEN_FIELD_MAX_LEVEL ? GARDEN_FIELD_COSTS[g.fieldLevel - 1] : null,
    keeperCost: GARDEN_KEEPER_COST,
    unlockCost: g.unlocked < GARDEN_MAX_PLOTS ? GARDEN_UNLOCK_COSTS[g.unlocked - GARDEN_FREE_PLOTS] : null,
    serverNow: now,
    plots: g.plots.map((pl) => {
      const seed = pl.seedId ? gardenSeedOf(pl.seedId) : null;
      return {
        seedId: pl.seedId,
        plantedAt: pl.seedId ? pl.plantedAt : 0,
        readyAt: seed ? pl.plantedAt + seed.growMs : 0,
        level: pl.level,
        auto: pl.auto,
        upgradeCost: pl.level < GARDEN_PLOT_MAX_LEVEL ? GARDEN_UPGRADE_COSTS[pl.level - 1] : null,
        yieldGold: seed ? gardenYieldGold(seed, gps, pl.level, g.fieldLevel) : 0,
        yieldGems: seed ? seed.gems : 0,
      };
    }),
    seeds: GARDEN_SEEDS.map((s) => ({ id: s.id, name: s.name, growMs: s.growMs, cost: s.cost, gems: s.gems, yieldGold: gardenYieldGold(s, gps, 1, g.fieldLevel) })),
  };
}

/* ---- ĐUA TOP VƯỜN TUẦN (chủ game chốt 2026-11-30: làm luôn, thưởng KC
 * là chính) ----
 * Điểm = TỔNG GIÁ TRỊ VÀNG THU HOẠCH trong tuần (thu tay 100% tính đủ,
 * thợ vườn thu hộ tính theo số vàng thực nhận 50%). Tuần từ 00:00 thứ Hai
 * giờ VN — dùng chung weekMondayOf với Đua Top Đảo; chốt lười ở yêu cầu
 * vườn đầu tiên của tuần mới, thưởng trả thẳng vào số dư Top 10. */
const GARDEN_RACE_PRIZES = [
  { gold: 100000, gems: 2000 }, // Top 1
  { gold: 75000, gems: 1500 },  // Top 2
  { gold: 50000, gems: 1000 },  // Top 3
  { gold: 25000, gems: 500 },   // Top 4–10
];
function gardenRacePrizeFor(rank) {
  if (rank < 1 || rank > 10) return null;
  if (rank <= 3) return GARDEN_RACE_PRIZES[rank - 1];
  return GARDEN_RACE_PRIZES[3];
}
function gardenWeekOf(p, now) { // điểm đua vườn tuần của người chơi (tự lăn sang tuần mới)
  const g = gardenStateOf(p);
  const { key } = weekMondayOf(now);
  if (g.week.key !== key) g.week = { key, score: 0, at: 0 };
  return g.week;
}
function gardenRaceAddScore(p, now, amount) {
  if (!(amount > 0)) return;
  const w = gardenWeekOf(p, now);
  w.score += Math.floor(amount);
  w.at = now;
}
function gardenRaceRowsFor(weekKey) { // bảng điểm 1 tuần từ dữ liệu thô đã lưu (không lăn tuần của ai)
  const rows = [];
  for (const p of Object.values(data.players)) {
    const w = p && p.garden && typeof p.garden === 'object' ? p.garden.week : null;
    if (!w || w.key !== weekKey || !(Number(w.score) > 0)) continue;
    rows.push({ playerId: p.playerId, name: playerDisplayName(p), score: Math.floor(w.score), at: Number(w.at) || 0 });
  }
  rows.sort((a, b) => (b.score - a.score) || (a.at - b.at));
  return rows;
}
async function settleGardenRaceIfNeeded(now) {
  const { key: currentKey } = weekMondayOf(now);
  if (!data.gardenRace || typeof data.gardenRace !== 'object') {
    data.gardenRace = { weekKey: currentKey, last: null };
    return;
  }
  if (data.gardenRace.weekKey === currentKey) return;
  const settledKey = data.gardenRace.weekKey;
  const winners = [];
  gardenRaceRowsFor(settledKey).forEach((r, i) => {
    const rank = i + 1;
    const prize = gardenRacePrizeFor(rank);
    if (!prize) return;
    const p = data.players[r.playerId];
    if (p) {
      p.gold = (p.gold || 0) + prize.gold;
      p.gems = (p.gems || 0) + prize.gems;
      p._clientGold = p.gold; p._clientGems = p.gems; // đồng bộ delta cho client của người thắng
    }
    winners.push({ rank, name: r.name, score: r.score, gold: prize.gold, gems: prize.gems });
  });
  data.gardenRace = { weekKey: currentKey, last: { weekKey: settledKey, winners } };
  await persistNow();
}

/* ---- ĐUA TOP ĐẢO TUẦN ----
 * Điểm đua = số cấp công trình xây TRONG tuần (tuần tính từ 00:00 thứ Hai
 * giờ VN) — cá voi nằm ì ở đảo cao vẫn thua người chăm xây tuần này. Sang
 * tuần mới, yêu cầu đảo đầu tiên sẽ CHỐT SỔ tuần cũ và tự trả thưởng cho
 * Top 10 (server ngủ khi rảnh nên không hẹn giờ nửa đêm được; chốt bằng
 * dữ liệu đã lưu tại thời điểm chốt — chỉ lệch vài phút đầu tuần). */
const ISLAND_RACE_PRIZES = [
  { gold: 400000, gems: 4000 },  // Top 1 — đã gấp đôi theo chốt của chủ game 2026-11-26
  { gold: 300000, gems: 3000 },  // Top 2
  { gold: 200000, gems: 2000 },  // Top 3
  { gold: 100000, gems: 1000 },  // Top 4–10
  { gold: 50000, gems: 500 },    // Top 11–20 — mở rộng 2026-11-27 theo chốt của chủ game
];
// Quà THAM GIA đua đảo: xây từ 10 cấp trong tuần mà nằm ngoài Top 10 vẫn có
// quà (hạng 11–20 được cộng thêm vào giải hạng) — giữ chân nhóm đua phía
// dưới thay vì chỉ thưởng nhóm đầu. Chốt của chủ game 2026-11-27.
const ISLAND_RACE_JOIN = { score: 10, gold: 30000, gems: 300 };
function islandRacePrizeFor(rank) {
  if (rank < 1 || rank > 20) return null;
  if (rank <= 3) return ISLAND_RACE_PRIZES[rank - 1];
  if (rank <= 10) return ISLAND_RACE_PRIZES[3];
  return ISLAND_RACE_PRIZES[4];
}
function weekMondayOf(now) { // {key: 'YYYY-MM-DD' của thứ Hai, endsAt: ms lúc tuần kết thúc}
  const d = new Date(now + 7 * 3600e3);
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - daysSinceMonday * 86400e3;
  return { key: new Date(monday).toISOString().slice(0, 10), endsAt: monday - 7 * 3600e3 + 7 * 86400e3 };
}
function islandWeekOf(p, now) { // điểm đua tuần của người chơi (tự lăn sang tuần mới)
  const isl = islandStateOf(p);
  const { key } = weekMondayOf(now);
  if (isl.week.key !== key) isl.week = { key, score: 0, at: 0 };
  return isl.week;
}
function raceRowsFor(weekKey) { // bảng điểm 1 tuần từ dữ liệu thô đã lưu (không lăn tuần của ai)
  const rows = [];
  for (const p of Object.values(data.players)) {
    const w = p && p.island && typeof p.island === 'object' ? p.island.week : null;
    if (!w || w.key !== weekKey || !(Number(w.score) > 0)) continue;
    rows.push({ playerId: p.playerId, name: playerDisplayName(p), islandNo: islandStateOf(p).no, score: Math.floor(w.score), at: Number(w.at) || 0, totalLevels: islandTotalLevels(p) });
  }
  rows.sort((a, b) => (b.score - a.score) || (a.at - b.at) || (b.islandNo - a.islandNo) || (b.totalLevels - a.totalLevels));
  return rows;
}
async function settleIslandRaceIfNeeded(now) {
  const { key: currentKey } = weekMondayOf(now);
  if (!data.islandRace || typeof data.islandRace !== 'object') {
    data.islandRace = { weekKey: currentKey, last: null };
    return;
  }
  if (data.islandRace.weekKey === currentKey) return;
  const settledKey = data.islandRace.weekKey;
  const winners = [];
  let extraPaid = 0; // số người nhận giải hạng 11–20
  let joinPaid = 0;  // số người nhận quà tham gia (ngoài Top 10, xây ≥10 cấp)
  raceRowsFor(settledKey).forEach((r, i) => {
    const rank = i + 1;
    const prize = islandRacePrizeFor(rank);
    const join = rank > 10 && r.score >= ISLAND_RACE_JOIN.score ? ISLAND_RACE_JOIN : null;
    const gold = (prize ? prize.gold : 0) + (join ? join.gold : 0);
    const gems = (prize ? prize.gems : 0) + (join ? join.gems : 0);
    const p = data.players[r.playerId];
    if (p && (gold > 0 || gems > 0)) {
      p.gold = (p.gold || 0) + gold;
      p.gems = (p.gems || 0) + gems;
      p._clientGold = p.gold; p._clientGems = p.gems; // đồng bộ delta cho client của người thắng
    }
    if (rank <= 10) {
      winners.push({ rank, name: r.name, islandNo: r.islandNo, score: r.score, gold: prize ? prize.gold : 0, gems: prize ? prize.gems : 0 });
    } else {
      if (prize) extraPaid++;
      if (join) joinPaid++;
    }
  });
  data.islandRace = { weekKey: currentKey, last: { weekKey: settledKey, winners, extraPaid, joinPaid } };
  await persistNow();
}

// Thưởng MỐC mỗi 10 cấp — nhận 1 lần, server kiểm chứng cấp thật rồi mới trả.
const LEVEL_MILESTONE_REWARDS = {
  // Cắt 50% toàn bộ quà mốc cấp theo chốt của Kien 2026-11-28 (bản cũ tổng
  // 55,3tr vàng + 49.900 KC là quá tay; bản này tổng 27,65tr + 24.950 KC).
  // Chỉ áp cho mốc CHƯA nhận — ai đã nhận theo mức cũ giữ nguyên.
  10: { gold: 12500, gems: 150 },
  20: { gold: 37500, gems: 300 },
  30: { gold: 100000, gems: 500 },
  40: { gold: 250000, gems: 750 },
  50: { gold: 750000, gems: 1500 },
  60: { gold: 1500000, gems: 2250 },
  70: { gold: 2500000, gems: 3000 },
  80: { gold: 4000000, gems: 4000 },
  90: { gold: 6000000, gems: 5000 },
  100: { gold: 12500000, gems: 7500 },
};
const REFERRAL_MILESTONE_EARNED = 100000; // cửa sổ "tài khoản còn mới" + mốc tính BẠN CHĂM (tier 1)
const REF_INSTANT_EARNED = 10000; // thưởng NGAY cho người mời chỉ trả khi bạn mới tự đào đủ chừng này (vá chống farm nick phụ 2026-11-28)
// 3 mốc thưởng cho người mời theo tổng đào tích lũy của TỪNG người được mời
// (làm lại 2026-11-24, thay mốc đơn 100.000 cũ): trả dần khi bạn càng chăm.
const REFERRAL_TIERS = [
  { earned: 100000, gold: 30000, gems: 500 },
  { earned: 500000, gold: 60000, gems: 1000 },
  { earned: 2000000, gold: 120000, gems: 2000 },
];
// Mốc theo SỐ BẠN CHĂM (bạn đã đào tích lũy >= 100.000) — server tự trả và ghi
// vào milestonesPaid của người mời, chống farm nick rác (nick không chơi = 0 thưởng).
const REF_ACTIVE_MILESTONES = [
  { count: 1, gold: 20000, gems: 400 },
  { count: 3, gold: 80000, gems: 1200 },
  { count: 5, gold: 200000, gems: 2400 },
  { count: 10, gold: 500000, gems: 6000 },
];
const BANKS = ['MB Bank', 'Vietcombank', 'Techcombank', 'ACB', 'BIDV', 'MoMo'];

// Thợ/máy thuê đào tự động (giá vàng, cộng vàng/giây), giá tăng 15% mỗi con đã có
const MINERS = [
  { id: 'tap_su',   name: 'Thợ Mỏ Tập Sự',   baseCost: 60,      gps: 0.0625 },
  { id: 'lanh_nghe', name: 'Thợ Mỏ Lành Nghề', baseCost: 450,   gps: 0.3125 },
  { id: 'doi_dao',  name: 'Đội Đào Vàng',    baseCost: 6000,    gps: 1.375 },
  { id: 'may_khoan', name: 'Máy Khoan Đá',   baseCost: 90000,   gps: 7.5 },
  { id: 'may_xuc',  name: 'Máy Xúc Vàng',    baseCost: 1200000, gps: 40.625 },
  { id: 'gian_khoan', name: 'Giàn Khoan Vàng', baseCost: 15000000, gps: 150 }, // giá 4,2tr -> 15tr (Kien chốt 2026-11-28); gps 200 -> 150 (giảm earn top, Kien chốt 2026-11-27)
];

/* ---------------- Bot Telegram: tin chào khi người chơi bấm /start ----------------
 * Biến môi trường:
 *  - BOT_TOKEN: token của @ThoMoVang_bot (chủ game tự đặt trên Render; KHÔNG ghi
 *    token vào code hay log). Không có BOT_TOKEN -> bot tắt, game chạy bình thường.
 *  - GAME_URL: địa chỉ public của game (Render tự cấp RENDER_EXTERNAL_URL; mặc
 *    định là bản live tho-mo-vang.onrender.com).
 *  - TELEGRAM_API_BASE: chỉ để test local với mock server (mặc định api.telegram.org).
 * Lúc khởi động, có BOT_TOKEN thì server tự gọi setWebhook trỏ về
 * /api/telegram-webhook của chính nó, kèm secret_token = sha256(BOT_TOKEN);
 * các update Telegram gửi tới được xác thực qua header
 * x-telegram-bot-api-secret-token.
 */
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const GAME_URL = (process.env.GAME_URL || process.env.RENDER_EXTERNAL_URL || 'https://tho-mo-vang.onrender.com').replace(/\/+$/, '');
const TELEGRAM_API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const WEBHOOK_SECRET = BOT_TOKEN ? crypto.createHash('sha256').update(BOT_TOKEN).digest('hex') : '';
const WELCOME_TEXT = [
  '👋 Chào mừng đến với Thợ Mỏ Vàng!',
  '',
  'Hãy bắt đầu nâng cấp thợ mỏ, gom vàng đổi kim cương và rút tiền thẳng về ngân hàng. Nâng cấp cấp độ thợ mỏ để tăng tốc độ đào và nhận nhiều phần thưởng hơn.',
  '',
  '⛏️ Chúc bạn đào được thật nhiều vàng!',
].join('\n');

async function telegramApi(method, payload) {
  const r = await fetch(TELEGRAM_API_BASE + '/bot' + BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return r.json().catch(() => ({}));
}

function fmtVN(n) {
  return String(Math.floor(Math.max(0, Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Lời chào /start kèm THÔNG TIN NGƯỜI CHƠI (Kien yêu cầu 2026-11-25, giống
// các bot game khác): tên + @username + ID lấy từ chính tin nhắn Telegram
// gửi tới (msg.from, không cần xin quyền gì thêm); nếu người chơi đã có
// tài khoản game thì kèm số liệu thật của họ (cấp, vàng, KC, ngày tham gia,
// mã giới thiệu), chưa có thì nhắc quà tân thủ.
function welcomeTextFor(from, chatId) {
  const lines = [WELCOME_TEXT, '', '👤 Thông tin của bạn:'];
  const name = [from && from.first_name, from && from.last_name].filter(Boolean).join(' ').trim();
  if (name) lines.push('• Tên: ' + name);
  if (from && from.username) lines.push('• Username: @' + from.username);
  lines.push('• ID Telegram: ' + chatId);
  const p = data.players['tg_' + chatId];
  if (p) {
    lines.push('• Cấp thợ: ' + (p.minerLevel || 1) + ' · Vàng: ' + fmtVN(p.gold) + ' · Kim cương: ' + fmtVN(p.gems));
    if (p.createdAt) {
      lines.push('• Tham gia: ' + new Date(p.createdAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }));
    }
    if (p.referralCode) lines.push('• Mã giới thiệu: ' + p.referralCode);
  } else {
    lines.push('• Bấm ⛏ Chơi Game để bắt đầu đào — tân thủ nhận ngay 50.000 vàng + 1.500 KC!');
  }
  return lines.join('\n');
}

async function sendWelcome(chatId, startPayload, from) {
  const gameUrl = startPayload ? GAME_URL + '/?startapp=' + encodeURIComponent(startPayload) : GAME_URL;
  const text = welcomeTextFor(from, chatId);
  const replyMarkup = {
    inline_keyboard: [
      [{ text: '⛏ Chơi Game', web_app: { url: gameUrl } }],
      [{ text: '📣 Kênh nhận mã quà', url: 'https://t.me/ThoMoVangOfficial' }],
    ],
  };
  // Gửi kèm ảnh banner (file banner-welcome.jpg nằm trong public/ của chính
  // server này, Telegram tự tải qua URL) + nội dung chào làm caption. Nếu gửi
  // ảnh lỗi (Telegram không tải được ảnh...) thì lùi về gửi tin chữ như cũ để
  // người chơi luôn nhận được lời chào.
  const photo = await telegramApi('sendPhoto', {
    chat_id: chatId,
    photo: GAME_URL + '/banner-welcome.jpg',
    caption: text,
    reply_markup: replyMarkup,
  });
  if (photo && photo.ok) return;
  await telegramApi('sendMessage', {
    chat_id: chatId,
    text,
    reply_markup: replyMarkup,
  });
}

async function registerTelegramWebhook() {
  if (!BOT_TOKEN) return;
  try {
    const j = await telegramApi('setWebhook', {
      url: GAME_URL + '/api/telegram-webhook',
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ['message'],
      drop_pending_updates: false,
    });
    console.log(j && j.ok ? 'Telegram webhook: đã đăng ký' : 'Telegram webhook: đăng ký thất bại - ' + ((j && j.description) || 'không rõ lý do'));
  } catch (e) {
    console.error('Telegram webhook: lỗi khi đăng ký:', e.message);
  }
}

/* ---------------- Lưu trữ ----------------
 * Hai backend, chọn theo biến môi trường:
 *  - Có DATABASE_URL  -> Neon Postgres qua HTTP API (giao thức của Neon serverless driver):
 *      POST https://<host trong connection string>/sql
 *      Header: Neon-Connection-String: <DATABASE_URL đầy đủ>, Content-Type: application/json
 *      Body:   {"query": "...", "params": [...]}   (tham số dạng $1, $2...)
 *      Đáp:    {"fields": [...], "rows": [[...], ...], "rowCount": n, "command": "..."}
 *    Toàn bộ state nằm ở 1 dòng id=1 của bảng game_state (cột data JSONB),
 *    đúng cấu trúc của data.json trước đây.
 *    Biến phụ NEON_HTTP_BASE (chỉ để test local với mock server, KHÔNG cần khi dùng
 *    Neon thật): ghi đè địa chỉ gốc, ví dụ NEON_HTTP_BASE=http://localhost:4517
 *    thì câu SQL được POST tới http://localhost:4517/sql.
 *  - Không có DATABASE_URL -> file data.json như cũ (chạy local).
 */
const DATABASE_URL = process.env.DATABASE_URL || '';
const USE_NEON = !!DATABASE_URL;
let NEON_SQL_URL = null;
if (USE_NEON) {
  if (process.env.NEON_HTTP_BASE) {
    NEON_SQL_URL = process.env.NEON_HTTP_BASE.replace(/\/+$/, '') + '/sql';
  } else {
    // Trích host từ connection string (kèm cổng nếu có), giữ nguyên cả host dạng -pooler
    NEON_SQL_URL = 'https://' + new URL(DATABASE_URL).host + '/sql';
  }
}

function emptyData() {
  return { players: {}, giftCodes: {}, redemptions: {}, withdrawals: [] };
}
function isValidData(d) {
  return !!d && !!d.players && !!d.giftCodes && !!d.redemptions && Array.isArray(d.withdrawals);
}
function loadDataFromFile() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return isValidData(d) ? d : emptyData();
  } catch (_) {
    return emptyData();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Gửi 1 câu SQL tới Neon HTTP API; thử lại tối đa 3 lần khi lỗi mạng/5xx (Neon khuyến nghị retry).
async function neonQuery(query, params) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(NEON_SQL_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Neon-Connection-String': DATABASE_URL,
        },
        body: JSON.stringify({ query, params: params || [] }),
      });
      const text = await resp.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { /* giữ null */ }
      if (!resp.ok) {
        const msg = (json && (json.message || json.error)) || ('Neon HTTP ' + resp.status);
        const err = new Error(msg);
        err.status = resp.status;
        throw err;
      }
      return json;
    } catch (e) {
      lastErr = e;
      // Lỗi 4xx (sai SQL/tham số) thì không thử lại; lỗi mạng/5xx thì thử lại
      if (e.status && e.status >= 400 && e.status < 500) break;
      if (attempt < 2) await sleep(250 * (attempt + 1));
    }
  }
  throw lastErr;
}

let data = emptyData();
// Hàng đợi ghi Neon: các lần ghi chạy nối tiếp nhau, không ghi chồng.
// Mỗi lần ghi chụp toàn bộ state tại thời điểm ghi thực tế nên luôn lưu bản mới nhất.
let writeChain = Promise.resolve();
function writeSnapshotNow() {
  const p = writeChain.then(async () => {
    const snapshot = JSON.stringify(data);
    await neonQuery(
      'INSERT INTO game_state (id, data, updated_at) VALUES (1, $1::jsonb, now()) ' +
      'ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
      [snapshot]
    );
  });
  // Giữ chuỗi không bị gãy khi 1 lần ghi lỗi; lỗi vẫn được báo cho lần ghi đang chờ (p)
  writeChain = p.catch(() => {});
  return p;
}

/* ---- Vá băng thông 2026-11-27: ghi gộp (write-behind) ----
 * persist() thường: chỉ đánh dấu "bẩn" và hẹn ghi gộp sau tối đa PERSIST_FLUSH_MS —
 * hàng chục lần gọi trong cửa sổ đó chỉ tốn 1 lần ghi toàn bộ state lên Neon.
 * (Bản cũ ghi ngay mỗi lần gọi → 8,44 GB "Service-Initiated" trong 4 ngày trên Render,
 * là nguyên nhân thật làm workspace hết 5 GB băng thông free và bị suspend.)
 * persistNow(): ghi NGAY và chờ xong — dùng cho các thao tác tiền/dùng-1-lần:
 * rút tiền, duyệt/trả rút, mã quà (tạo/nhận), công cụ owner (reset/adjust/credit), chốt đua đảo.
 * Khi tiến trình nhận SIGTERM/SIGINT (systemd stop/restart, deploy) sẽ flush lần cuối
 * trước khi thoát, nên cửa sổ mất dữ liệu thực tế chỉ còn khi sập nguồn/kill -9. */
const PERSIST_FLUSH_MS = 5000;
let persistDirty = false;
let persistTimer = null;
function schedulePersist() {
  if (persistTimer || !USE_NEON) return;
  persistTimer = setTimeout(() => { persistTimer = null; flushPersist(); }, PERSIST_FLUSH_MS);
  if (persistTimer.unref) persistTimer.unref();
}
async function flushPersist() {
  if (!persistDirty) return;
  persistDirty = false;
  try {
    await writeSnapshotNow();
  } catch (e) {
    persistDirty = true; // ghi lỗi -> giữ bẩn để lần hẹn sau thử lại
    console.error('persist flush failed:', e && e.message ? e.message : e);
    schedulePersist();
  }
}
function persist() {
  if (!USE_NEON) {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, DATA_FILE);
    return Promise.resolve();
  }
  persistDirty = true;
  schedulePersist();
  return Promise.resolve();
}
async function persistNow() {
  if (!USE_NEON) return persist();
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  persistDirty = true;
  await flushPersist();
}
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    try {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
      await Promise.race([flushPersist(), sleep(4000)]);
    } catch (_) { /* bỏ qua */ }
    process.exit(0);
  });
}

async function initStorage() {
  if (USE_NEON) {
    await neonQuery(
      'CREATE TABLE IF NOT EXISTS game_state (id INT PRIMARY KEY, data JSONB, updated_at TIMESTAMPTZ DEFAULT now())'
    );
    const r = await neonQuery('SELECT data FROM game_state WHERE id = 1');
    const row = r && Array.isArray(r.rows) ? r.rows[0] : null;
    if (row) {
      let v = Array.isArray(row) ? row[0] : row.data;
      if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { v = null; } }
      if (isValidData(v)) data = v;
    }
    console.log('storage: neon');
  } else {
    data = loadDataFromFile();
    console.log('storage: file');
  }
}

/* ---------------- Logic game phía server ---------------- */
function minerCost(type, owned) {
  return Math.floor(type.baseCost * Math.pow(1.15, owned));
}
/* ---- Luật quá tải đội thợ (Kien chốt 2026-11-28): đội quá đông thì quản
 * lý kém hiệu quả. TỔNG số thợ (gồm robot/AI — mỗi loại client-only tính
 * tối đa 5, đúng như khi tính gps) trên 50 → hiệu suất ĐỘI THỢ còn 70%,
 * trên 100 → còn 45%. Thợ chính theo cấp không bị giảm. Áp mọi người chơi. */
function fleetSizeOf(save, extras) {
  let n = 0;
  for (const m of MINERS) n += Math.max(0, Math.floor((save.miners && save.miners[m.id]) || 0));
  if (extras && extras.ownedExtra) {
    for (const id of Object.keys(EXTRA_MINERS)) n += Math.min(5, Math.max(0, Math.floor(extras.ownedExtra[id] || 0)));
  }
  return n;
}
function congestionFactor(size) { return size > 100 ? 0.45 : size > 50 ? 0.7 : 1; }
function minersFleetGpsOf(save) {
  let g = 0;
  for (const m of MINERS) g += m.gps * ((save.miners && save.miners[m.id]) || 0);
  return g;
}
function gpsOf(save) {
  const extras = extrasOf(save.tasks);
  const main = BASE_RATE + RATE_PER_LEVEL * (save.minerLevel || 1);
  const fleet = minersFleetGpsOf(save) + extraGpsOf(extras);
  return main + fleet * congestionFactor(fleetSizeOf(save, extras));
}
// Thu nhập offline giữ cách tính cũ (không gồm robot/AI) nhưng vẫn chịu quá tải.
function offlineGpsOf(save) {
  const extras = extrasOf(save.tasks);
  const main = BASE_RATE + RATE_PER_LEVEL * (save.minerLevel || 1);
  return main + minersFleetGpsOf(save) * congestionFactor(fleetSizeOf(save, extras));
}
/* ---- Vá chống gian lận 2026-11-24: kiểm chứng việc MUA THỢ phía server ----
 * Giá thuê THẬT phía client (App.tsx MINERS, tăng x1.15 mỗi con đã có) — bảng
 * baseCost trong MINERS phía server là số cũ, không dùng cho kiểm tra này. */
const MINER_CHECK_PRICES = { tap_su: 60, lanh_nghe: 450, doi_dao: 6000, may_khoan: 90000, may_xuc: 1200000, gian_khoan: 15000000 }; // tăng giá thợ chống phình đội, Kien chốt 2026-11-28
// Hai loại thợ chỉ có phía client (đóng gói trong extras __tmv): giá + gps hiện tại.
const EXTRA_MINERS = {
  robot: { baseCost: 180000000, gps: 700 }, // giá 60tr -> 180tr (Kien chốt 2026-11-28); gps 1000 -> 700 (giảm earn top, Kien chốt 2026-11-27)
  mo_tu_dong: { baseCost: 300000000, gps: 1500 }, // giá giảm 990tr -> 300tr theo yêu cầu Kien 2026-11-25; gps 5312.5 -> 3500 (giảm earn top, Kien chốt 2026-11-27) -> 1500 (Kien chốt 2026-11-28: AI hoàn vốn quá nhanh so với Robot)
};
// Tổng giá hình học (không làm tròn từng con) để kiểm tra khả năng chi trả.
function seriesCost(base, from, to) {
  if (to <= from || base <= 0) return 0;
  return base * Math.pow(1.15, from) * (Math.pow(1.15, to - from) - 1) / 0.15;
}
// Giá đúng như client tính: ceil(base x 1.15^k) cho từng con thuê thêm.
function hireCostExact(base, from, to) {
  let t = 0;
  const n = Math.min(to, from + 5000);
  for (let k = from; k < n; k++) t += Math.ceil(base * Math.pow(1.15, k));
  if (to > n) t += Math.ceil(seriesCost(base, n, to));
  return t;
}
// Số lượng tối đa mua được trong ngân sách (nhị phân trên giá hình học).
function affordableCount(base, from, want, budget) {
  if (!Number.isFinite(want)) return from; // số khai khống kiểu 1e999 (Infinity) — bỏ qua, tránh vòng lặp vô hạn
  if (want <= from || seriesCost(base, from, want) <= budget) return want;
  let lo = from, hi = want;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (seriesCost(base, from, mid) <= budget) lo = mid; else hi = mid - 1;
  }
  return lo;
}
// Đọc extras (client đóng gói JSON trong tasks.progress.__tmv); null nếu hỏng.
function extrasOf(tasks) {
  try {
    const raw = tasks && tasks.progress && tasks.progress.__tmv;
    if (!raw) return null;
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : null;
  } catch { return null; }
}
// gps cộng thêm từ thợ client-only ĐÃ ĐƯỢC LƯU (đã qua kiểm chứng chi trả).
function extraGpsOf(extras) {
  if (!extras || !extras.ownedExtra) return 0;
  let g = 0;
  for (const [id, def] of Object.entries(EXTRA_MINERS)) {
    const n = Math.min(5, Math.max(0, Math.floor(extras.ownedExtra[id] || 0)));
    g += def.gps * n;
  }
  return g;
}
function makeReferralCode(playerId) {
  const h = crypto.createHash('sha256').update(playerId).digest('hex').slice(0, 6).toUpperCase();
  return 'TMV' + h;
}
function newSave(playerId, now) {
  return {
    playerId,
    gold: START_GOLD,
    gems: START_GEMS,
    minerLevel: 1,
    miners: {},
    tapPower: 6,
    sessionEnd: 0,          // mốc hết phiên đào (ms epoch); 0 = chưa mở phiên
    lastSeen: now,
    createdAt: now,
    referralCode: makeReferralCode(playerId),
    displayName: '',          // tên hiển thị trên bảng xếp hạng (client gửi kèm tên Telegram khi lưu)
    referredBy: null,
    refMilestoneDone: false, // (cũ) đã trả thưởng mốc 100.000 kiểu cũ chưa — giữ để di trú
    refTiersPaid: 0,          // số tier thưởng ref đã trả cho người giới thiệu nhờ player này (0..3)
    channelClaimed: false,    // đã nhận thưởng nhiệm vụ tham gia kênh chưa (server là nguồn sự thật, client không khai được)
    levelClaims: [],          // các mốc cấp người chơi đã nhận thưởng (vd [10, 20]) — server là nguồn sự thật
    raid: { date: '', used: 0, shieldUntil: 0, pending: null, log: [] }, // PvP đột kích: lượt/ngày, khiên, đối thủ đang nhắm, nhật ký — server là nguồn sự thật
    lastAdChestAt: 0,         // mốc mở rương vàng ads gần nhất (ms) — cooldown phía server, client không khai được
    adChestDay: '', adChestCount: 0, // rương vàng ads: ngày VN + số rương đã mở hôm nay (trần AD_CHEST_DAILY_MAX) — server là nguồn sự thật
    adGemsDay: '', adGemsCount: 0,   // KC ads: ngày VN + số lượt đã nhận hôm nay (trần AD_GEMS_DAILY_MAX) — server là nguồn sự thật
    adTicketDay: '', adTicketCount: 0, // vé đột kích ads: ngày VN + số lượt đã nhận hôm nay (trần AD_TICKET_DAILY_MAX) — server là nguồn sự thật
    adShieldDay: '', adShieldCount: 0, // khiên ads: ngày VN + số lượt đã nhận hôm nay (trần AD_SHIELD_DAILY_MAX) — server là nguồn sự thật
    adTaskDay: '', adTaskCount: 0, // nhiệm vụ AdsGram: ngày VN + số nhiệm vụ đã nhận thưởng hôm nay (trần AD_TASK_DAILY_MAX) — server là nguồn sự thật
    gemsDay: '', gemsClaimed: 0,     // KC client tự khai qua save hôm nay (trần SAVE_GEMS_DAILY_CAP cho phần không có vàng chống lưng) — vá 2026-11-28
    refInstantPaid: false,           // thưởng NGAY cho người mời đã trả nhờ player này chưa (chỉ có nghĩa khi referredBy khác null; bản ghi cũ không có field này -> undefined, KHÔNG trả bù) — vá 2026-11-28
    adjustments: [],                 // lịch sử owner TRỪ vàng/KC (thu hồi phần bất minh) — xem POST /api/players/adjust
    island: { no: 1, buildings: [0, 0, 0, 0, 0], log: [], week: { key: '', score: 0, at: 0 } }, // Đảo Vàng: số đảo + cấp 5 công trình + nhật ký + điểm đua tuần — server là nguồn sự thật
    wheel: { date: '', spins: 0, adUsed: 0 }, // Vòng quay: ngày VN, lượt quay đang có, lượt ads đã dùng hôm nay — server là nguồn sự thật
    inv: {},                  // Túi đồ chợ vật phẩm: { itemId: số lượng } — server là nguồn sự thật, client không khai được
    fund: { deposits: [] },   // Quỹ Đầu Tư: các khoản gửi vàng đang khóa [{id, tierId, amount, kc, item, startAt, matureAt}] — server là nguồn sự thật
    framesOwned: [],          // Khung đại diện ĐÃ MUA bằng KC (khung mở bằng cấp tính động, không lưu ở đây)
    nametagsOwned: [],        // Name tag ĐÃ MUA bằng KC (cấp 1 'go' miễn phí, tính động trong nametagsOwnedOf)
    _burst: 15000,            // ngân sách chống gian lận còn lại (xem POST /api/save)
    _burstGems: 2000,         // ngân sách KC theo thời gian (vá 2026-11-24)
    friendsCount: 0,
    milestonesPaid: [],
    lastCheckin: null,      // 'YYYY-MM-DD'
    checkinStreak: 0,
    tasks: { date: null, progress: {}, claimed: [] },
    achievementsClaimed: [],
    totalEarned: 0,
    totalTaps: 0,
  };
}
function getOrCreatePlayer(playerId, now) {
  // Chỉ tạo trong bộ nhớ; handler gọi hàm này luôn `await persist()` sau khi xử lý xong
  if (!data.players[playerId]) {
    data.players[playerId] = newSave(playerId, now);
  }
  return data.players[playerId];
}
/* ---- Giới thiệu bạn bè: server là nguồn sự thật ---- */
// Số bạn bè THẬT của 1 người chơi = số player có referredBy là mình (đếm từ state,
// không tin con số friendsCount lưu sẵn — tránh số mô phỏng/farm từ bản cũ).
function friendsCountOf(playerId) {
  let n = 0;
  for (const p of Object.values(data.players)) if (p.referredBy === playerId) n++;
  return n;
}
// Số lượt một mã quà đã được nhập thành công (đếm trên toàn bộ người chơi).
function giftUsedCountOf(code) {
  let n = 0;
  for (const codes of Object.values(data.redemptions)) if (Array.isArray(codes) && codes.includes(code)) n++;
  return n;
}
// Mã giới thiệu của người đã mời player này (để client hiển thị), null nếu chưa có.
function referredByCodeOf(save) {
  if (!save.referredBy) return null;
  const inviter = data.players[save.referredBy];
  return inviter ? inviter.referralCode : null;
}
// Số tier thưởng ref đã trả cho người giới thiệu nhờ player này. Bản ghi cũ
// (chưa có refTiersPaid) đã nhận mốc 100.000 kiểu cũ (+18.000/+90) thì tính là
// đã qua tier 1 — không trả trùng khi lên cơ chế mới.
function refTiersPaidOf(save) {
  if (Number.isInteger(save.refTiersPaid)) return save.refTiersPaid;
  return save.refMilestoneDone ? 1 : 0;
}
// Số BẠN CHĂM của 1 người chơi = số người được mình mời đã đào tích lũy >= mốc.
function activeFriendsCountOf(playerId) {
  let n = 0;
  for (const p of Object.values(data.players)) {
    if (p.referredBy === playerId && (p.totalEarned || 0) >= REFERRAL_MILESTONE_EARNED) n++;
  }
  return n;
}
// Danh sách bạn bè đã mời kèm tiến độ đào (cho tab Bạn bè hiển thị động lực).
function refFriendsOf(playerId) {
  return Object.values(data.players)
    .filter((p) => p.referredBy === playerId)
    .map((p) => ({ code: p.referralCode, totalEarned: p.totalEarned || 0, tiersPaid: refTiersPaidOf(p) }))
    .sort((a, b) => b.totalEarned - a.totalEarned)
    .slice(0, 50);
}
// Gói thông tin ref trả kèm các đáp save cho client hiển thị.
function refInfoOf(save) {
  return {
    tiers: REFERRAL_TIERS,
    activeMilestones: REF_ACTIVE_MILESTONES,
    activeCount: activeFriendsCountOf(save.playerId),
    activePaid: Array.isArray(save.milestonesPaid) ? save.milestonesPaid : [],
    friends: refFriendsOf(save.playerId),
    inviteeReward: REFERRAL_REWARD,
    inviterReward: REFERRAL_INVITER_REWARD,
  };
}
// Trả thưởng MỐC SỐ BẠN CHĂM cho người mời (mỗi mốc đúng 1 lần, ghi milestonesPaid).
function payRefActiveMilestonesIfDue(inviter) {
  if (!Array.isArray(inviter.milestonesPaid)) inviter.milestonesPaid = [];
  const active = activeFriendsCountOf(inviter.playerId);
  let changed = false;
  for (const m of REF_ACTIVE_MILESTONES) {
    if (active >= m.count && !inviter.milestonesPaid.includes(m.count)) {
      inviter.gold += m.gold;
      inviter.gems += m.gems;
      inviter.milestonesPaid.push(m.count);
      changed = true;
    }
  }
  return changed;
}
// Trả thưởng NGAY cho người giới thiệu (+5.000 vàng/+100 KC) — TỪ 2026-11-28
// chỉ trả khi người được mời tự đào đủ REF_INSTANT_EARNED, chống farm bằng
// nick phụ ghi nhận ref hàng loạt. Cờ refInstantPaid PHẢI là false tường
// minh (handler ghi nhận ref mới đặt) — bản ghi cũ không có cờ này
// (undefined) nghĩa là người mời đã được trả theo luật cũ, không trả bù.
function payRefInstantIfDue(save) {
  if (!save.referredBy || save.refInstantPaid !== false) return false;
  if ((save.totalEarned || 0) < REF_INSTANT_EARNED) return false;
  save.refInstantPaid = true;
  const inviter = data.players[save.referredBy];
  if (!inviter || inviter.playerId === save.playerId) return false;
  inviter.gold += REFERRAL_INVITER_REWARD.gold;
  inviter.gems += REFERRAL_INVITER_REWARD.gems;
  inviter.friendsCount = friendsCountOf(inviter.playerId);
  return true;
}
// Trả các tier thưởng cho người giới thiệu theo tổng đào tích lũy của người
// được mời (3 tier leo thang). Người giới thiệu offline vẫn được cộng thẳng
// vào bản ghi của họ, lần sau mở game sẽ thấy.
function payRefTiersIfDue(save) {
  if (!save.referredBy) return false;
  let paid = refTiersPaidOf(save);
  if (paid >= REFERRAL_TIERS.length) { save.refTiersPaid = paid; save.refMilestoneDone = true; return false; }
  if ((save.totalEarned || 0) < REFERRAL_TIERS[paid].earned) { save.refTiersPaid = paid; return false; }
  const inviter = data.players[save.referredBy];
  if (!inviter || inviter.playerId === save.playerId) return false;
  let changed = false;
  while (paid < REFERRAL_TIERS.length && (save.totalEarned || 0) >= REFERRAL_TIERS[paid].earned) {
    inviter.gold += REFERRAL_TIERS[paid].gold;
    inviter.gems += REFERRAL_TIERS[paid].gems;
    paid++;
    changed = true;
  }
  save.refTiersPaid = paid;
  save.refMilestoneDone = paid >= 1;
  if (changed) {
    inviter.friendsCount = friendsCountOf(inviter.playerId);
    payRefActiveMilestonesIfDue(inviter);
  }
  return changed;
}
/* ---- Rút tiền: chuẩn hoá bản ghi khi trả ra API ----
 * Đơn cũ lưu status "Chờ xử lý" (tiếng Việt) và account/name; đơn mới lưu status
 * mã 'pending' và thêm accountNumber/accountName/processedAt. Khi trả ra API
 * quy tất cả về một dạng thống nhất: status 'pending' | 'paid' | 'rejected',
 * accountNumber/accountName luôn có, processedAt null khi chưa xử lý. */
function withdrawalStatusOf(w) {
  if (w.status === 'paid' || w.status === 'rejected') return w.status;
  return 'pending'; // cả 'pending' (mới) lẫn 'Chờ xử lý' (cũ) đều là chưa xử lý
}
function publicWithdrawal(w) {
  return {
    id: w.id,
    playerId: w.playerId,
    method: w.method || 'bank',
    bank: w.bank,
    account: w.account,
    name: w.name,
    accountNumber: w.accountNumber || w.account || '',
    accountName: w.accountName || w.name || '',
    gold: w.gold,
    vnd: w.vnd,
    sanctioned: !!w.sanctioned, // true = đơn bị tịch thu khi reset tài khoản gian lận (không hoàn vàng)
    note: w.note || '', // ghi chú của chủ game khi xử lý đơn (người chơi thấy trong lịch sử rút)
    status: withdrawalStatusOf(w),
    createdAt: w.createdAt,
    processedAt: w.processedAt || null,
  };
}
/* Tổng vàng một người đã rút TRONG TUẦN này (từ 00:00 thứ Hai giờ VN,
 * dùng chung mốc tuần với Đua Top Đảo): tính cả đơn đang chờ + đã trả;
 * đơn bị TỪ CHỐI không tính (vàng đã hoàn, chủ game từ chối vì lý do
 * nghiệp vụ chứ không phải người chơi đã nhận tiền). */
function withdrawUsedThisWeek(playerId, now) {
  const start = weekMondayOf(now).endsAt - 7 * 86400e3;
  let used = 0;
  for (const w of data.withdrawals) {
    if (w.playerId !== playerId) continue;
    if (withdrawalStatusOf(w) === 'rejected') continue;
    if ((w.createdAt || 0) >= start) used += Math.floor(w.gold || 0);
  }
  return used;
}

// Tính vàng offline: chỉ trong thời gian phiên còn hiệu lực, tối đa 6 giờ, 25% tốc độ thường
function applyOffline(save, now) {
  const last = save.lastSeen || now;
  let seconds = Math.floor((now - last) / 1000);
  if (seconds <= 0) { save.lastSeen = now; return 0; }
  if (seconds > OFFLINE_CAP_SECONDS) seconds = OFFLINE_CAP_SECONDS;
  // phần thời gian offline nằm trong phiên đào còn hiệu lực
  let inSession = 0;
  if (save.sessionEnd && save.sessionEnd > last) {
    const sessionLeftAtLeave = Math.floor((save.sessionEnd - last) / 1000);
    inSession = Math.min(seconds, Math.max(0, sessionLeftAtLeave));
  }
  const earned = Math.floor(offlineGpsOf(save) * inSession * OFFLINE_RATE);
  if (earned > 0) {
    save.gold += earned;
    save.totalEarned = (save.totalEarned || 0) + earned;
    // Khoản chờ NHÂN ×4 bằng ads: phần 75% còn lại (= 3 lần phần 25% vừa
    // cấp) để POST /api/ad-offline trả sau khi người chơi xem hết ads —
    // server tự giữ số này, client không khai khống được; ghi đè khoản chờ
    // cũ mỗi lần có thu nhập offline mới.
    save.offlineBoost = { extra: earned * 3, at: now };
  }
  save.lastSeen = now;
  return earned;
}

/* ---------------- HTTP helpers ---------------- */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = '';
    req.on('data', (c) => { chunks += c; if (chunks.length > 1e6) req.destroy(); });
    req.on('end', () => {
      if (!chunks) return resolve({});
      try { resolve(JSON.parse(chunks)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
function isOwner(req) {
  return !!OWNER_KEY && !!req.headers['x-owner-key'] && req.headers['x-owner-key'] === OWNER_KEY;
}
/* ---- Xác thực Telegram initData (vá bảo mật 2026-11-24) ----
 * Tài khoản tg_<id> phải chứng minh danh tính bằng initData do Telegram ký
 * (HMAC-SHA256, khoá dẫn xuất từ BOT_TOKEN). Thiếu lớp này, bất kỳ ai biết
 * ID Telegram của người khác cũng đọc/ghi được save của họ và tạo đơn rút
 * tiền hộ về tài khoản ngân hàng của mình. */
function telegramUserIdOf(initData) {
  if (!BOT_TOKEN || !initData || typeof initData !== 'string') return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const checkString = [...params.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([k, v]) => k + '=' + v)
      .join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const computed = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
    const a = Buffer.from(computed);
    const b = Buffer.from(String(hash));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const user = JSON.parse(params.get('user') || 'null');
    return user && Number.isFinite(user.id) ? String(user.id) : null;
  } catch { return null; }
}
function requestAuthorizedFor(req, playerId) {
  if (!playerId.startsWith('tg_')) return true; // người chơi trình duyệt: id ngẫu nhiên không đoán được
  if (!BOT_TOKEN) return true; // bot chưa bật (môi trường dev) — chưa có người chơi Telegram thật
  const uid = telegramUserIdOf(req.headers['x-telegram-init-data']);
  return uid !== null && uid === playerId.slice(3);
}
/* ---- Giới hạn tần suất tối thiểu (vá bảo mật 2026-11-24) ---- */
const rateBuckets = new Map();
function rateLimited(key, limit, windowMs) {
  const t = Date.now();
  const arr = (rateBuckets.get(key) || []).filter((x) => t - x < windowMs);
  arr.push(t);
  rateBuckets.set(key, arr);
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return arr.length > limit;
}
function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

/* ---------------- Server ---------------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const now = Date.now();

  try {
    /* ---- GET /api/save?playerId= ---- */
    if (req.method === 'GET' && url.pathname === '/api/save') {
      const playerId = url.searchParams.get('playerId');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, String(playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      const save = getOrCreatePlayer(String(playerId), now);
      const offlineEarned = applyOffline(save, now);
      payRefInstantIfDue(save); // thưởng ngay cho người mời nếu bạn này vừa đào đủ mốc
      payRefTiersIfDue(save); // vàng offline cũng tính vào tổng đào tích lũy
      payRefActiveMilestonesIfDue(save);
      save.friendsCount = friendsCountOf(save.playerId);
      // Client nhận đúng số dư này khi tải game -> mốc báo cáo của client = server
      save._clientGold = save.gold;
      save._clientGems = save.gems;
      await persist();
      return sendJson(res, 200, { save, offlineEarned, miners: MINERS, refInfo: refInfoOf(save), referredByCode: referredByCodeOf(save) });
    }

    /* ---- POST /api/save ---- */
    if (req.method === 'POST' && url.pathname === '/api/save') {
      const body = await readBody(req);
      const playerId = body.playerId;
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, String(playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('save:' + String(playerId), 90, 30000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      // Tài khoản bot của hệ thống: không cho ghi đè qua đường save của client.
      const existingRec = data.players[String(playerId)];
      if (existingRec && existingRec.bot) {
        return sendJson(res, 403, { error: 'Tài khoản hệ thống' });
      }
      const save = getOrCreatePlayer(String(playerId), now);
      // Tên hiển thị cho bảng xếp hạng: client gửi kèm tên Telegram của
      // chính người chơi (chỉ là trang trí) — gọt ký tự điều khiển/xuống
      // dòng, gộp khoảng trắng, cắt tối đa 40 ký tự.
      if (typeof body.displayName === 'string') {
        const dn = body.displayName.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (dn) save.displayName = dn;
      }
      const inc = body.save || {};

      // Kiểm tra hợp lý: mọi số phải hữu hạn và không âm
      const numFields = ['gold', 'gems', 'minerLevel', 'tapPower', 'totalEarned', 'totalTaps', 'friendsCount', 'checkinStreak'];
      for (const f of numFields) {
        if (inc[f] !== undefined && (!Number.isFinite(inc[f]) || inc[f] < 0)) {
          return sendJson(res, 400, { error: 'Số liệu không hợp lệ: ' + f });
        }
      }
      // ---- Chống gian lận (vá 2026-11-24) ----
      // Hạn mức kiếm vàng theo THỜI GIAN THẬT qua "ngân sách" _burst: nạp lại
      // theo (gps server tự tính x2 + chạm đào) x số giây từ lần lưu trước,
      // trần 600.000 để các khoản nhận một lần hợp lệ (điểm danh theo gps,
      // nhiệm vụ, rương quảng cáo) không bị chặn nhầm. Bản vá này thay đệm cố
      // định +200.000/lần lưu trước đây — script gửi save liên tục từng bơm
      // vàng nằm trong khoản đệm đó. Vàng server tự cộng (offline, ref, mã
      // quà, hoàn rút tiền) không đi qua hạn mức này.
      const dtSec = Math.max(1, (now - (save._lastSync || save.lastSeen || now)) / 1000);
      const maxGemsGain = 20000;
      const storedExtras = extrasOf(save.tasks);
      const incExtras = extrasOf(inc.tasks);
      let clickLevel = 1;
      const clRaw = (incExtras && incExtras.clickLevel) || (storedExtras && storedExtras.clickLevel);
      if (Number.isFinite(clRaw)) clickLevel = Math.min(500, Math.max(1, Math.floor(clRaw)));
      const refill = (gpsOf(save) * 2 + Math.max(10, clickLevel * 10)) * dtSec;
      if (!Number.isFinite(save._burst)) save._burst = 100000;
      const allowance = Math.min(600000, save._burst + refill);
      // Số thợ tăng lên phải TRẢ ĐỦ TIỀN: tổng giá các thợ mới (tính theo giá
      // thật phía client) phải nằm trong khả năng chi trả = số dư server +
      // hạn mức kỳ này; khai khống bị cắt bớt số lượng ngay tại server, và giá
      // trị phần thuê được trừ vào hạn mức tăng vàng của kỳ (hireCost).
      const hasMinerReport = inc.miners && typeof inc.miners === 'object';
      const claimedMiners = {};
      if (hasMinerReport) {
        for (const m of MINERS) {
          const n = inc.miners[m.id];
          if (Number.isInteger(n) && n >= 0) claimedMiners[m.id] = n;
        }
      }
      let hireCost = 0;
      let budget = save.gold + allowance;
      if (hasMinerReport) {
        for (const m of MINERS) {
          const old = (save.miners && save.miners[m.id]) || 0;
          const want0 = claimedMiners[m.id] || 0;
          if (want0 > old) {
            const want = affordableCount(MINER_CHECK_PRICES[m.id], old, want0, budget);
            claimedMiners[m.id] = want;
            const c = hireCostExact(MINER_CHECK_PRICES[m.id], old, want);
            hireCost += c;
            budget -= c;
          }
        }
      }
      // Tương tự với 2 thợ client-only trong extras (robot / mỏ tự động AI):
      // cắt khai khống theo cùng ngân sách và ghi extras đã cắt trở lại save.
      if (incExtras && incExtras.ownedExtra && typeof incExtras.ownedExtra === 'object') {
        let extrasDirty = false;
        for (const [id, def] of Object.entries(EXTRA_MINERS)) {
          const oldRaw = Number(storedExtras && storedExtras.ownedExtra && storedExtras.ownedExtra[id]);
          const old = Number.isFinite(oldRaw) ? Math.min(1000, Math.max(0, Math.floor(oldRaw))) : 0;
          const wantRaw = Number(incExtras.ownedExtra[id]);
          const want0 = Number.isFinite(wantRaw) ? Math.min(1000, Math.max(0, Math.floor(wantRaw))) : old;
          if (want0 > old) {
            const want = affordableCount(def.baseCost, old, want0, budget);
            if (want !== want0) { incExtras.ownedExtra[id] = want; extrasDirty = true; }
            const c = hireCostExact(def.baseCost, old, want);
            hireCost += c;
            budget -= c;
          }
        }
        if (extrasDirty && inc.tasks && inc.tasks.progress) {
          inc.tasks.progress.__tmv = JSON.stringify(incExtras);
        }
      }
      // Vàng/KC gộp theo DELTA thay vì ghi đè tuyệt đối: các khoản server tự cộng
      // (thưởng giới thiệu/mốc bạn bè, đổi mã quà...) nằm trong số dư server nhưng
      // client chưa biết — ghi đè tuyệt đối sẽ xoá mất chúng ở lần save sau.
      // Mốc tính delta do CLIENT gửi kèm (baseGold/baseGems = số dư server gần
      // nhất client đã nhận): delta khi đó chỉ gồm phần client tự kiếm/tiêu kể từ
      // mốc của chính nó, nên save cũ đến trễ sau một khoản server cộng cũng không
      // xoá được khoản cộng đó, bất kể thứ tự xử lý. Thiếu mốc (bundle cũ) thì
      // dùng _clientGold phía server làm mốc dự phòng.
      let goldDeltaReported = 0; // delta vàng client báo kỳ này (dùng để tính phần KC có vàng chống lưng ở khối KC dưới)
      const goldBeforeSave = save.gold; // số dư vàng server TRƯỚC save này — trần cho phần vàng chống lưng (client không báo khống quá số dư thật được)
      if (inc.gold !== undefined) {
        const base = Number.isFinite(inc.baseGold) ? inc.baseGold
          : (Number.isFinite(save._clientGold) ? save._clientGold : save.gold);
        goldDeltaReported = inc.gold - base;
        let delta = goldDeltaReported;
        const cap = allowance - hireCost;
        if (delta > cap) delta = Math.floor(cap);
        save.gold = Math.max(0, Math.floor(save.gold + delta));
        save._clientGold = save.gold;
        save._burst = Math.max(0, allowance - Math.max(0, delta + hireCost));
      } else {
        save._burst = allowance;
      }
      // KC tăng cũng theo NGÂN SÁCH THỜI GIAN như vàng (vá 2026-11-24): trần
      // cũ +20.000/lần lưu không gắn thời gian nên script gửi save liên tục
      // bơm KC không giới hạn. VÁ TIẾP 2026-11-28: (1) bỏ khoản nạp phẳng
      // +30/lần lưu — chỉ nạp 5/giây theo thời gian thật, vì khoản phẳng
      // khiến script gửi save tối đa bơm ~105 KC/giây; (2) thêm TRẦN NGÀY
      // SAVE_GEMS_DAILY_CAP cho phần KC KHÔNG có vàng chống lưng (điểm
      // danh +10, chuỗi 7 ngày +300, nhiệm vụ vài trăm/ngày đều dưới trần).
      // Phần KC có vàng chống lưng = client đổi vàng -> KC ngay trong UI
      // (delta vàng âm tương ứng, tỉ lệ 150:1): đó là hoán đổi chứ không
      // phải phát hành, và sau khi rương Chợ bị trần 100 vàng/KC thì hoán
      // đổi vòng tròn luôn lỗ — cho qua không trần ngày.
      if (!Number.isFinite(save._burstGems)) save._burstGems = 2000;
      const gemsAllowance = Math.min(maxGemsGain, save._burstGems + dtSec * 5);
      let rawGemsDelta = 0;
      if (inc.gems !== undefined) {
        const base = Number.isFinite(inc.baseGems) ? inc.baseGems
          : (Number.isFinite(save._clientGems) ? save._clientGems : save.gems);
        rawGemsDelta = inc.gems - base;
        let delta = rawGemsDelta;
        let unbackedUsed = 0;
        if (delta > 0) {
          // Phần KC có VÀNG CHỐNG LƯNG: client vừa tiêu vàng thật trong cùng
          // save này (đổi vàng -> KC trong UI, 150 vàng/KC), giới hạn bởi
          // số dư vàng server trước save — hoán đổi 1 chiều, không trần.
          const backed = goldDeltaReported < 0
            ? Math.floor(Math.min(-goldDeltaReported, goldBeforeSave) / EXCHANGE_RATE)
            : 0;
          const backedApplied = Math.min(delta, backed);
          // Phần KHÔNG chống lưng (điểm danh/nhiệm vụ/chuỗi do client cộng):
          // qua cả ngân sách thời gian lẫn trần ngày.
          const unbackedWanted = delta - backedApplied;
          if (unbackedWanted > 0) {
            gemsDailyOf(save, now);
            const room = Math.max(0, SAVE_GEMS_DAILY_CAP - save.gemsClaimed);
            unbackedUsed = Math.min(unbackedWanted, Math.floor(gemsAllowance), room);
            save.gemsClaimed += unbackedUsed;
          }
          delta = backedApplied + unbackedUsed;
        }
        save.gems = Math.max(0, Math.floor(save.gems + delta));
        save._clientGems = save.gems;
        save._burstGems = Math.max(0, gemsAllowance - unbackedUsed);
      } else {
        save._burstGems = gemsAllowance;
      }
      // Cấp thợ: server chỉ công nhận số cấp mà khoản KC ĐÃ TRỪ trong cùng
      // lần lưu này trả đủ (5.000 KC/cấp) — trước đây client tự khai cấp,
      // gps phía server phồng theo cấp khống, làm vỡ trần chống gian lận và
      // vàng offline (vá 2026-11-24). Giảm cấp thì tự do (vô hại).
      if (Number.isFinite(inc.minerLevel)) {
        const want = Math.floor(inc.minerLevel);
        const cur = save.minerLevel || 1;
        if (want <= cur) {
          save.minerLevel = Math.max(1, want);
        } else {
          const paidLevels = Math.floor(Math.max(0, -rawGemsDelta) / UPGRADE_COST_GEMS);
          save.minerLevel = Math.min(cur + paidLevels, 10000);
        }
      }

      const keep = ['tapPower', 'totalTaps',
        'lastCheckin', 'checkinStreak', 'tasks', 'achievementsClaimed'];
      for (const f of keep) if (inc[f] !== undefined) save[f] = inc[f];
      if (Number.isFinite(inc.totalEarned)) {
        // Tổng đào tích lũy là căn cứ trả thưởng ref cho người giới thiệu —
        // không cho tăng nhanh hơn khả năng kiếm thật của kỳ này, tránh tự
        // khai 2.000.000 để người mời lĩnh đủ 3 tier + mốc bạn chăm.
        const capEarned = (save.totalEarned || 0) + allowance;
        save.totalEarned = Math.max(save.totalEarned || 0, Math.min(inc.totalEarned, capEarned));
      }
      if (hasMinerReport) save.miners = claimedMiners;
      if (Number.isFinite(inc.sessionEnd) && inc.sessionEnd >= 0) {
        // phiên tối đa 4 giờ kể từ hiện tại (cộng thêm độ trễ nhỏ)
        save.sessionEnd = Math.min(inc.sessionEnd, now + SESSION_SECONDS * 1000 + 60000);
      }
      payRefInstantIfDue(save);
      payRefTiersIfDue(save);
      payRefActiveMilestonesIfDue(save);
      save.friendsCount = friendsCountOf(save.playerId);
      save._lastSync = now;
      save.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save, refInfo: refInfoOf(save), referredByCode: referredByCodeOf(save) });
    }

    /* ---- /api/exchange ĐÃ GỠ (vá kinh tế 2026-11-28) ----
     * Endpoint đổi vàng -> KC phía server từng tồn tại nhưng client chính
     * thức KHÔNG dùng (đổi trong UI đi qua /api/save và bị ngân sách KC
     * ghìm). Để nó sống tạo vòng lặp in vàng: đổi vàng -> KC phía
     * server (không trần) rồi mua Rương vàng ở Chợ mở ra tới 1.000 vàng/KC.
     * Gỡ hẳn endpoint; lời gọi tới đây rơi xuống 404 như route lạ. */

    /* ---- POST /api/redeem {playerId, code} ---- */
    if (req.method === 'POST' && url.pathname === '/api/redeem') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, String(body.playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('redeem:' + clientIp(req), 15, 60000)) {
        return sendJson(res, 429, { error: 'Nhập mã quá nhanh, thử lại sau ít phút' });
      }
      const save = getOrCreatePlayer(String(body.playerId), now);
      const code = String(body.code || '').trim().toUpperCase();
      const gift = data.giftCodes[code];
      if (!gift) return sendJson(res, 404, { error: 'Mã quà tặng không tồn tại' });
      if (gift.revoked) return sendJson(res, 400, { error: 'Mã quà này đã bị thu hồi' });
      const used = data.redemptions[save.playerId] || [];
      if (used.includes(code)) return sendJson(res, 400, { error: 'Bạn đã dùng mã này rồi (mỗi mã chỉ dùng 1 lần)' });
      // Giới hạn tổng số lượt nhập (maxUses = null -> không giới hạn; mã cũ không
      // có trường này cũng là không giới hạn). Kiểm tra và ghi nhận diễn ra đồng
      // bộ trong cùng một lần xử lý nên 2 người nhập đồng thời không vượt giới hạn.
      const maxUses = gift.maxUses == null ? null : gift.maxUses;
      if (maxUses != null && giftUsedCountOf(code) >= maxUses) {
        return sendJson(res, 400, { error: 'Mã quà đã hết lượt nhập rồi' });
      }
      used.push(code);
      data.redemptions[save.playerId] = used;
      save.gold += gift.gold || 0;
      save.gems += gift.gems || 0;
      save._clientGold = save.gold; save._clientGems = save.gems; // client nhận số dư này trong đáp
      save._lastSync = now; save.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save, reward: { gold: gift.gold || 0, gems: gift.gems || 0 } });
    }

    /* ---- POST /api/giftcodes (owner) / GET /api/giftcodes (owner) ---- */
    if (url.pathname === '/api/giftcodes') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      if (req.method === 'POST') {
        const body = await readBody(req);
        const code = String(body.code || '').trim().toUpperCase();
        if (!code) return sendJson(res, 400, { error: 'Thiếu mã code' });
        const gold = Math.max(0, Math.floor(body.gold || 0));
        const gems = Math.max(0, Math.floor(body.gems || 0));
        // maxUses tuỳ chọn: không gửi / null / rỗng -> null (không giới hạn).
        let maxUses = null;
        if (body.maxUses !== undefined && body.maxUses !== null && body.maxUses !== '') {
          const n = Number(body.maxUses);
          if (!Number.isInteger(n) || n < 1 || n > 1000000) {
            return sendJson(res, 400, { error: 'Số lượt nhập tối đa phải là số nguyên từ 1 đến 1.000.000 (hoặc để trống nếu không giới hạn)' });
          }
          maxUses = n;
        }
        data.giftCodes[code] = { gold, gems, createdAt: now, maxUses };
        await persistNow();
        return sendJson(res, 200, { ok: true, code, gold, gems, maxUses });
      }
      if (req.method === 'GET') {
        const giftCodes = {};
        for (const [code, g] of Object.entries(data.giftCodes)) {
          giftCodes[code] = {
            gold: g.gold || 0,
            gems: g.gems || 0,
            createdAt: g.createdAt || 0,
            maxUses: g.maxUses == null ? null : g.maxUses,
            usedCount: giftUsedCountOf(code),
            revoked: !!g.revoked,
            revokedAt: g.revokedAt || 0,
          };
        }
        return sendJson(res, 200, { giftCodes });
      }
    }

    /* ---- POST /api/giftcodes/revoke (owner): thu hồi 1 mã quà ----
       Mã bị thu hồi không nhập được nữa (redeem trả lỗi riêng); người đã nhập
       trước đó giữ nguyên thưởng. Tạo lại mã trùng tên sẽ ghi đè = mở lại. */
    if (req.method === 'POST' && url.pathname === '/api/giftcodes/revoke') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const body = await readBody(req);
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return sendJson(res, 400, { error: 'Thiếu mã code' });
      const gift = data.giftCodes[code];
      if (!gift) return sendJson(res, 404, { error: 'Mã quà tặng không tồn tại' });
      if (gift.revoked) return sendJson(res, 400, { error: 'Mã này đã bị thu hồi rồi' });
      gift.revoked = true;
      gift.revokedAt = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, code, revoked: true });
    }

    /* ---- POST /api/withdraw ---- */
    if (req.method === 'POST' && url.pathname === '/api/withdraw') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, String(body.playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      const save = getOrCreatePlayer(String(body.playerId), now);
      const gold = Math.floor(body.gold);
      const method = String(body.method || '');
      const bank = String(body.bank || '');
      const account = String(body.account || '').trim();
      const name = String(body.name || '').trim();
      if (!Number.isFinite(gold) || gold < WITHDRAW_MIN_GOLD) {
        return sendJson(res, 400, { error: 'Số vàng rút tối thiểu là ' + WITHDRAW_MIN_GOLD.toLocaleString('vi-VN') + ' vàng' });
      }
      if (!BANKS.includes(bank) && method !== 'momo') return sendJson(res, 400, { error: 'Ngân hàng/ví không hợp lệ' });
      if (!account || !name) return sendJson(res, 400, { error: 'Thiếu số tài khoản hoặc tên người nhận' });
      if ((bank === 'MoMo' || method === 'momo') && !/^0\d{9}$/.test(account)) {
        return sendJson(res, 400, { error: 'Số ví MoMo phải là số điện thoại 10 số bắt đầu bằng 0' });
      }
      if (save.gold < gold) return sendJson(res, 400, { error: 'Không đủ vàng để rút' });
      const weekUsed = withdrawUsedThisWeek(save.playerId, now);
      const weekLeft = WITHDRAW_WEEKLY_CAP_GOLD - weekUsed;
      if (gold > weekLeft) {
        return sendJson(res, 400, { error: weekLeft > 0
          ? 'Trần rút tuần: mỗi người tối đa ' + fmtGoldVN(WITHDRAW_WEEKLY_CAP_GOLD) + ' vàng/tuần — bạn đã dùng ' + fmtGoldVN(weekUsed) + ' vàng, chỉ còn rút được ' + fmtGoldVN(weekLeft) + ' vàng. Hạn mức mở lại 00:00 thứ Hai, thưởng được trả vào thứ Hai hằng tuần.'
          : 'Bạn đã rút hết hạn mức ' + fmtGoldVN(WITHDRAW_WEEKLY_CAP_GOLD) + ' vàng của tuần này — hạn mức mở lại 00:00 thứ Hai, thưởng được trả vào thứ Hai hằng tuần nhé.' });
      }
      save.gold -= gold;
      const wd = {
        id: crypto.randomBytes(6).toString('hex'),
        playerId: save.playerId,
        method: method || 'bank',
        bank, account, name,
        accountNumber: account, accountName: name,
        gold,
        vnd: Math.floor(gold * WITHDRAW_RATE),
        status: 'pending',
        createdAt: now,
        processedAt: null,
      };
      data.withdrawals.push(wd);
      save._clientGold = save.gold; save._clientGems = save.gems; // client nhận số dư này trong đáp
      save._lastSync = now; save.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save, withdrawal: publicWithdrawal(wd) });
    }

    /* ---- GET /api/withdrawals : của 1 người chơi, hoặc tất cả nếu là owner ---- */
    if (req.method === 'GET' && url.pathname === '/api/withdrawals') {
      if (isOwner(req)) {
        // Chủ game: toàn bộ đơn, mới nhất trước, đủ trường để hiển thị + đối soát
        const all = data.withdrawals.map(publicWithdrawal).sort((a, b) => b.createdAt - a.createdAt);
        return sendJson(res, 200, { withdrawals: all });
      }
      const playerId = url.searchParams.get('playerId');
      // Không có playerId nghĩa là đang đòi xem TOÀN BỘ đơn — việc đó chỉ dành
      // cho chủ game (đã xử lý ở nhánh owner phía trên) nên trả 401.
      if (!playerId) return sendJson(res, 401, { error: 'Thiếu playerId (xem toàn bộ đơn cần mã chủ game)' });
      if (!requestAuthorizedFor(req, String(playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      return sendJson(res, 200, { withdrawals: data.withdrawals.filter((w) => w.playerId === String(playerId)).map(publicWithdrawal) });
    }

    /* ---- POST /api/withdrawals/update (owner) {id, action: "paid" | "rejected"} ----
     * Chủ game xử lý đơn rút: "paid" = đã chuyển khoản xong; "rejected" = từ chối
     * và HOÀN LẠI đúng số vàng của đơn vào số dư người chơi. Chỉ xử lý được đơn
     * đang chờ (pending); đơn đã xử lý rồi thì báo lỗi rõ ràng. */
    if (req.method === 'POST' && url.pathname === '/api/withdrawals/update') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const body = await readBody(req);
      const id = String(body.id || '');
      const action = String(body.action || '');
      if (action !== 'paid' && action !== 'rejected') {
        return sendJson(res, 400, { error: 'Hành động không hợp lệ (chỉ "paid" hoặc "rejected")' });
      }
      const wd = data.withdrawals.find((w) => String(w.id) === id);
      if (!wd) return sendJson(res, 404, { error: 'Không tìm thấy đơn rút tiền' });
      if (withdrawalStatusOf(wd) !== 'pending') {
        return sendJson(res, 400, { error: 'Đơn này đã được xử lý rồi' });
      }
      wd.status = action;
      wd.processedAt = now;
      // Ghi chú của chủ game gửi kèm cho người chơi (vd: lý do từ chối — điền
      // sai thông tin). Làm sạch: bỏ ký tự điều khiển, gộp khoảng trắng, tối đa
      // 300 ký tự. Chỉ lưu khi có nội dung.
      const adminNote = String(body.note ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (adminNote) wd.note = adminNote;
      if (action === 'rejected') {
        // Cộng thẳng vào bản ghi server của người chơi. KHÔNG đụng _clientGold:
        // cơ chế gộp delta ở POST /api/save sẽ giữ khoản hoàn này cho họ kể cả
        // khi một save cũ của họ đến trễ sau lúc từ chối.
        const player = data.players[wd.playerId];
        if (player) player.gold += wd.gold;
      }
      await persistNow();
      return sendJson(res, 200, { ok: true, withdrawal: publicWithdrawal(wd) });
    }

    /* ---- POST /api/players/reset (owner) {playerId} ----
     * Xử lý tài khoản gian lận: TỊCH THU toàn bộ vàng/KC + đội thợ và đưa tài
     * khoản về trạng thái người chơi mới. Mọi đơn rút đang chờ của họ bị từ
     * chối KHÔNG hoàn vàng (khác nút "Từ chối" thường) và gắn cờ sanctioned
     * để phân biệt trong lịch sử. Bản ghi mới giữ playerId, mã giới thiệu,
     * người giới thiệu và ngày tạo gốc; lịch sử nhập mã quà được giữ nguyên
     * để họ không farm lại quà. Client cũ của họ không hồi được tài sản:
     * các save sau reset vẫn đi qua cơ chế delta + kiểm chứng mua thợ/cấp
     * với ngân sách của tài khoản mới (50.000 vàng). */
    if (req.method === 'POST' && url.pathname === '/api/players/reset') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const body = await readBody(req);
      const pid = String(body.playerId || '');
      const old = data.players[pid];
      if (!old) return sendJson(res, 404, { error: 'Không tìm thấy người chơi này' });
      let pendingGold = 0;
      let pendingCount = 0;
      for (const w of data.withdrawals) {
        if (w.playerId === pid && withdrawalStatusOf(w) === 'pending') {
          w.status = 'rejected';
          w.sanctioned = true;
          w.processedAt = now;
          pendingGold += w.gold || 0;
          pendingCount++;
        }
      }
      const confiscated = { gold: (old.gold || 0) + pendingGold, gems: old.gems || 0, pendingCount };
      const fresh = newSave(pid, now);
      fresh.createdAt = old.createdAt || now;
      fresh.referredBy = old.referredBy || null;
      fresh.resets = (old.resets || 0) + 1;
      fresh.lastResetAt = now;
      data.players[pid] = fresh;
      await persistNow();
      return sendJson(res, 200, { ok: true, playerId: pid, confiscated, resets: fresh.resets });
    }

    /* ---- POST /api/players/adjust (owner) {playerId, gold, gems} ----
     * TRỪ vàng/KC của 1 tài khoản để thu hồi phần tài sản BẤT MINH mà KHÔNG
     * reset: giữ nguyên đội thợ/cấp/tổng đào/bạn bè. Số trừ kẹp theo số dư
     * thật; trừ xong đồng bộ _clientGold/_clientGems và vì gộp save tính
     * delta theo mốc của chính client đó nên client cũ không hồi lại được
     * phần đã trừ. Mỗi lần trừ ghi vào adjustments[] để truy vết. Dùng thay
     * tịch thu khi muốn giữ người chơi (Kien chốt 2026-11-27). */
    if (req.method === 'POST' && url.pathname === '/api/players/adjust') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const body = await readBody(req);
      const pid = String(body.playerId || '');
      const p = data.players[pid];
      if (!p) return sendJson(res, 404, { error: 'Không tìm thấy người chơi này' });
      const dGold = Math.min(Math.max(0, Math.floor(Number(body.gold) || 0)), p.gold || 0);
      const dGems = Math.min(Math.max(0, Math.floor(Number(body.gems) || 0)), p.gems || 0);
      if (dGold <= 0 && dGems <= 0) return sendJson(res, 400, { error: 'Hãy nhập số vàng hoặc KC cần trừ (lớn hơn 0)' });
      p.gold -= dGold;
      p.gems -= dGems;
      p._clientGold = p.gold; p._clientGems = p.gems;
      if (!Array.isArray(p.adjustments)) p.adjustments = [];
      p.adjustments.push({ at: now, gold: dGold, gems: dGems, kind: 'deduct' });
      p.adjustments = p.adjustments.slice(-20);
      p.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, playerId: pid, deducted: { gold: dGold, gems: dGems }, gold: p.gold, gems: p.gems });
    }

    /* ---- POST /api/players/credit (owner) {playerId, gold, gems} ----
     * CỘNG vàng/KC cho 1 tài khoản — chiều ngược của /adjust, dùng để HOÀN
     * LẠI khi trừ nhầm tay (ca Quân Nguyễn 2026-11-27: định trừ 18,4tr mà
     * trừ sạch 40,8tr) hoặc cộng thưởng thủ công. Cộng xong đồng bộ
     * _clientGold/_clientGems như adjust; ghi adjustments[] kind:'credit'. */
    if (req.method === 'POST' && url.pathname === '/api/players/credit') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const body = await readBody(req);
      const pid = String(body.playerId || '');
      const p = data.players[pid];
      if (!p) return sendJson(res, 404, { error: 'Không tìm thấy người chơi này' });
      const cGold = Math.min(Math.max(0, Math.floor(Number(body.gold) || 0)), 1000000000);
      const cGems = Math.min(Math.max(0, Math.floor(Number(body.gems) || 0)), 1000000000);
      if (cGold <= 0 && cGems <= 0) return sendJson(res, 400, { error: 'Hãy nhập số vàng hoặc KC cần cộng (lớn hơn 0)' });
      p.gold = (p.gold || 0) + cGold;
      p.gems = (p.gems || 0) + cGems;
      p._clientGold = p.gold; p._clientGems = p.gems;
      if (!Array.isArray(p.adjustments)) p.adjustments = [];
      p.adjustments.push({ at: now, gold: cGold, gems: cGems, kind: 'credit' });
      p.adjustments = p.adjustments.slice(-20);
      p.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, playerId: pid, credited: { gold: cGold, gems: cGems }, gold: p.gold, gems: p.gems });
    }

    /* ---- GET /api/players/adjustments?playerId= (owner) ----
     * Tra cứu số dư hiện tại + lịch sử trừ/cộng của 1 tài khoản để owner
     * biết CHÍNH XÁC lần trừ gần nhất là bao nhiêu trước khi hoàn lại. */
    if (req.method === 'GET' && url.pathname === '/api/players/adjustments') {
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      const pid = String(url.searchParams.get('playerId') || '');
      const p = data.players[pid];
      if (!p) return sendJson(res, 404, { error: 'Không tìm thấy người chơi này' });
      const list = (Array.isArray(p.adjustments) ? p.adjustments : []).map((a) => ({
        at: a.at || 0, gold: a.gold || 0, gems: a.gems || 0, kind: a.kind || 'deduct',
      }));
      return sendJson(res, 200, { ok: true, playerId: pid, gold: p.gold || 0, gems: p.gems || 0, adjustments: list });
    }

    /* ---- POST /api/referral {playerId, code} ----
     * Cơ chế giới thiệu THẬT do server kiểm tra (chống farm), làm lại 2026-11-24:
     * - Ghi nhận: mã phải tồn tại; không tự giới thiệu mình; mỗi người chỉ có 1 người
     *   giới thiệu; chỉ ghi nhận khi tài khoản còn "mới" (tổng đào tích lũy < 100.000).
     * - Ngay khi ghi nhận: người được mời +25.000 vàng/+500 KC. Người mời
     *   +5.000/+100 KC — TỪ 2026-11-28 trả MUỘN khi bạn mới tự đào đủ
     *   REF_INSTANT_EARNED (10.000) qua payRefInstantIfDue, chống farm
     *   nick phụ ghi nhận ref hàng loạt chỉ để hốt KC của người mời.
     * - Người mời nhận thêm 3 tier leo thang theo tổng đào của người được mời
     *   (100.000 / 500.000 / 2.000.000 — xem payRefTiersIfDue) và các mốc SỐ BẠN
     *   CHĂM do server tự trả (xem payRefActiveMilestonesIfDue). */
    if (req.method === 'POST' && url.pathname === '/api/referral') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, String(body.playerId))) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('referral:' + String(body.playerId), 10, 60000) || rateLimited('referral-ip:' + clientIp(req), 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít phút' });
      }
      const me = getOrCreatePlayer(String(body.playerId), now);
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return sendJson(res, 400, { error: 'Hãy nhập mã giới thiệu của bạn bè' });
      if (me.referredBy) return sendJson(res, 400, { error: 'Bạn đã có người giới thiệu rồi' });
      if (code === me.referralCode) return sendJson(res, 400, { error: 'Không thể tự giới thiệu mình' });
      const inviter = Object.values(data.players).find((p) => p.referralCode === code);
      if (!inviter) return sendJson(res, 404, { error: 'Mã giới thiệu không tồn tại' });
      if ((me.totalEarned || 0) >= REFERRAL_MILESTONE_EARNED) {
        return sendJson(res, 400, { error: 'Tài khoản đã chơi lâu, không nhập mã giới thiệu được nữa' });
      }
      me.referredBy = inviter.playerId;
      me.refMilestoneDone = false;
      me.refTiersPaid = 0;
      me.gold += REFERRAL_REWARD.gold;
      me.gems += REFERRAL_REWARD.gems;
      me.refInstantPaid = false; // người mời nhận +5.000/+100 khi bạn này đào đủ REF_INSTANT_EARNED (payRefInstantIfDue)
      payRefInstantIfDue(me); // bạn mới nào đã đào sẵn >= 10.000 trước khi ghi nhận thì trả ngay
      inviter.friendsCount = friendsCountOf(inviter.playerId);
      // KHÔNG đụng _clientGold/_clientGems của người mời: client của họ chưa biết
      // khoản cộng này, cơ chế gộp delta ở POST /api/save sẽ giữ nó cho họ.
      me.friendsCount = friendsCountOf(me.playerId);
      payRefTiersIfDue(me);
      me._clientGold = me.gold; me._clientGems = me.gems; // người được mời nhận số dư này trong đáp
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, {
        save: me,
        reward: REFERRAL_REWARD,
        inviterReward: REFERRAL_INVITER_REWARD,
        refInfo: refInfoOf(me),
        referredByCode: inviter.referralCode,
      });
    }

    /* ---- POST /api/channel-claim {playerId} ----
     * Nhiệm vụ "Tham gia kênh": server kiểm chứng người chơi CÓ THẬT là thành
     * viên kênh @ThoMoVangOfficial qua Bot API getChatMember (bot phải được
     * thêm làm admin của kênh thì mới tra được), rồi mới cộng thưởng 1 lần.
     * Chưa tham gia -> 200 {joined:false} (không phải lỗi). Không tra được
     * (bot chưa làm admin / Telegram lỗi) -> 503, không kết luận oan. */
    if (req.method === 'POST' && url.pathname === '/api/channel-claim') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (!playerId.startsWith('tg_')) {
        return sendJson(res, 400, { error: 'Hãy mở game trong Telegram để làm nhiệm vụ này' });
      }
      if (rateLimited('channel:' + playerId, 15, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      if (!BOT_TOKEN) {
        return sendJson(res, 503, { error: 'Tính năng tạm thời chưa sẵn sàng, thử lại sau' });
      }
      const me = getOrCreatePlayer(playerId, now);
      if (me.channelClaimed) {
        return sendJson(res, 400, { error: 'Bạn đã nhận thưởng nhiệm vụ này rồi' });
      }
      const userId = Number(playerId.slice(3));
      if (!Number.isFinite(userId) || userId <= 0) {
        return sendJson(res, 400, { error: 'Không xác định được tài khoản Telegram' });
      }
      let resp = null;
      try {
        resp = await telegramApi('getChatMember', { chat_id: CHANNEL_ID, user_id: userId });
      } catch { resp = null; }
      if (!resp || resp.ok !== true || !resp.result) {
        return sendJson(res, 503, { error: 'Chưa kiểm tra được, vui lòng thử lại sau ít phút' });
      }
      const st = resp.result.status;
      const joined = st === 'creator' || st === 'administrator' || st === 'member'
        || (st === 'restricted' && resp.result.is_member === true);
      if (!joined) return sendJson(res, 200, { joined: false });
      me.gold += CHANNEL_REWARD.gold;
      me.gems += CHANNEL_REWARD.gems;
      me.channelClaimed = true;
      me._clientGold = me.gold; me._clientGems = me.gems; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { joined: true, save: me, reward: CHANNEL_REWARD });
    }

    /* ---- POST /api/ad-chest {playerId} ----
     * Rương vàng quảng cáo: client chỉ gọi sau khi AdsGram xác nhận xem hết
     * ads; số vàng do SERVER tính từ tốc độ đào thật của chính người chơi
     * (gpsOf + extraGpsOf — client không khai khống được): gps x 300 giây
     * (5 phút thu nhập), sàn 5.000, trần 250.000. Cooldown 60 giây/lần bằng
     * lastAdChestAt phía server nên gọi thẳng endpoint cũng không farm
     * được; TỪ 2026-11-27 thêm TRẦN 15 rương/ngày VN (adChestCount) vì chỉ
     * cooldown thôi chưa đủ — farm cả đêm được hàng chục triệu. Khoản cộng
     * đi qua _clientGold để gộp delta không ghi đè mất. */
    if (req.method === 'POST' && url.pathname === '/api/ad-chest') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adchest:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const waitMs = AD_CHEST_COOLDOWN_MS - (now - (Number(me.lastAdChestAt) || 0));
      if (waitMs > 0) {
        const waitSec = Math.ceil(waitMs / 1000);
        return sendJson(res, 429, { error: `Rương vàng vừa mở rồi — đợi ${waitSec} giây nữa nhé`, retryAfterSec: waitSec });
      }
      adDailyOf(me, now);
      if (me.adChestCount >= AD_CHEST_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã mở đủ ${AD_CHEST_DAILY_MAX} rương vàng rồi — mai quay lại nhé`, chestLeft: 0 });
      }
      const gps = gpsOf(me);
      const reward = Math.min(AD_CHEST_CAP, Math.max(AD_CHEST_MIN, Math.round(gps * AD_CHEST_SECONDS)));
      me.gold += reward;
      me.lastAdChestAt = now;
      me.adChestCount++;
      me._clientGold = me.gold; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward: { gold: reward }, gps, chestLeft: AD_CHEST_DAILY_MAX - me.adChestCount });
    }

    /* ---- POST /api/ad-gems {playerId} ----
     * KC miễn phí xem ads: TỪ 2026-11-27 do SERVER cấp (trước đây client tự
     * cộng +120 rồi gộp qua save — không kiểm chứng được, bơm KC bằng save
     * giả cũng qua). Client chỉ gọi sau khi AdsGram xác nhận xem hết ads;
     * trần AD_GEMS_DAILY_MAX lượt/ngày VN đếm phía server (adGemsCount). */
    if (req.method === 'POST' && url.pathname === '/api/ad-gems') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adgems:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      adDailyOf(me, now);
      if (me.adGemsCount >= AD_GEMS_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã nhận đủ ${AD_GEMS_DAILY_MAX} lượt KC miễn phí rồi — mai quay lại nhé`, gemsLeft: 0 });
      }
      me.gems += AD_GEMS_REWARD;
      me.adGemsCount++;
      me._clientGems = me.gems; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward: { gems: AD_GEMS_REWARD }, gemsLeft: AD_GEMS_DAILY_MAX - me.adGemsCount });
    }

    /* ---- POST /api/ad-raid-ticket {playerId} ----
     * Vé đột kích miễn phí xem ads (1.6.25, Kien chốt 30/11 sau khi thấy số
     * AdsGram): client gọi sau khi AdsGram xác nhận xem hết; server cộng
     * thẳng +1 lượt đánh hôm nay (raid.bonus — cùng cơ chế vé ở chợ và ô
     * vòng quay), trần AD_TICKET_DAILY_MAX lượt/ngày VN. Thưởng là lượt
     * đánh chứ không phải vàng/KC nên không đẻ nợ rút tiền. */
    if (req.method === 'POST' && url.pathname === '/api/ad-raid-ticket') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adticket:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      adDailyOf(me, now);
      if (me.adTicketCount >= AD_TICKET_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã nhận đủ ${AD_TICKET_DAILY_MAX} vé đột kích miễn phí rồi — mai quay lại nhé`, ticketLeft: 0 });
      }
      const r = raidStateOf(me, now);
      r.bonus = (r.bonus || 0) + 1;
      me.adTicketCount++;
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward: { raidBonus: 1 }, ticketLeft: AD_TICKET_DAILY_MAX - me.adTicketCount, raid: raidInfoFor(me, now) });
    }

    /* ---- POST /api/ad-shield {playerId} ----
     * Khiên miễn phí xem ads (1.6.25): client gọi sau khi AdsGram xác nhận
     * xem hết; server cộng +2 giờ khiên (cộng dồn từ mốc hiện tại như khiên
     * ở chợ), trần AD_SHIELD_DAILY_MAX lượt/ngày VN. Khiên là vật phẩm bảo
     * vệ, không quy ra tiền rút được. */
    if (req.method === 'POST' && url.pathname === '/api/ad-shield') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adshield:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      adDailyOf(me, now);
      if (me.adShieldCount >= AD_SHIELD_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã nhận đủ ${AD_SHIELD_DAILY_MAX} lượt khiên miễn phí rồi — mai quay lại nhé`, shieldLeft: 0 });
      }
      const r = raidStateOf(me, now);
      r.shieldUntil = Math.max(now, r.shieldUntil || 0) + AD_SHIELD_MS;
      me.adShieldCount++;
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward: { shieldMs: AD_SHIELD_MS }, shieldLeft: AD_SHIELD_DAILY_MAX - me.adShieldCount, raid: raidInfoFor(me, now) });
    }

    /* ---- POST /api/ad-task {playerId} ----
     * Thưởng nhiệm vụ AdsGram (1.6.26): client nhúng web component
     * <adsgram-task> (block task-62716) ở tab Nhiệm vụ; khi người chơi làm
     * xong nhiệm vụ và bấm Nhận, component bắn sự kiện 'reward' thì client
     * gọi endpoint này. Server cấp AD_TASK_REWARD_GEMS KC/lượt, trần
     * AD_TASK_DAILY_MAX lượt/ngày VN — cùng mô hình tin cậy như /api/ad-gems
     * (client báo hoàn thành, server đếm + khóa trần). */
    if (req.method === 'POST' && url.pathname === '/api/ad-task') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adtask:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      adDailyOf(me, now);
      if (me.adTaskCount >= AD_TASK_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã nhận đủ ${AD_TASK_DAILY_MAX} nhiệm vụ quảng cáo rồi — mai quay lại nhé`, taskLeft: 0 });
      }
      me.gems += AD_TASK_REWARD_GEMS;
      me.adTaskCount++;
      me._clientGems = me.gems; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward: { gems: AD_TASK_REWARD_GEMS }, taskLeft: AD_TASK_DAILY_MAX - me.adTaskCount });
    }

    /* ---- POST /api/ad-offline {playerId} ----
     * Nhận ×4 thu nhập offline bằng ads (Kien chốt 2026-11-28): phần 25%
     * đã được applyOffline cộng sẵn lúc tải game; endpoint này trả nốt
     * 75% còn lại (offlineBoost.extra do server tự tính và giữ lúc cấp
     * phần 25%) để tổng nhận đủ 100%. Chống farm: khoản chờ dùng 1 lần
     * (xóa ngay khi trả), hết hạn sau OFFLINE_BOOST_WINDOW_MS, trần
     * AD_OFFLINE_DAILY_MAX lượt/ngày VN; thời gian offline là thời gian
     * thật nên đăng xuất/đăng nhập liên tục cũng không nhân thêm được. */
    if (req.method === 'POST' && url.pathname === '/api/ad-offline') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('adoffline:' + playerId, 10, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const pending = me.offlineBoost;
      if (!pending || !Number.isFinite(pending.extra) || pending.extra <= 0) {
        return sendJson(res, 400, { error: 'Chưa có thu nhập offline nào đang chờ nhân ×4 — hãy quay lại sau khi bạn offline một lúc nhé' });
      }
      if (now - (Number(pending.at) || 0) > OFFLINE_BOOST_WINDOW_MS) {
        me.offlineBoost = null;
        await persist();
        return sendJson(res, 400, { error: 'Đã quá hạn nhân ×4 cho khoản offline này (30 phút) — phần 25% bạn đã nhận rồi' });
      }
      adDailyOf(me, now);
      if (me.adOfflineCount >= AD_OFFLINE_DAILY_MAX) {
        return sendJson(res, 429, { error: `Hôm nay bạn đã nhân ×4 thu nhập offline đủ ${AD_OFFLINE_DAILY_MAX} lần rồi — mai quay lại nhé`, boostLeft: 0 });
      }
      const extra = Math.floor(pending.extra);
      me.gold += extra;
      me.totalEarned = (me.totalEarned || 0) + extra;
      me.offlineBoost = null;
      me.adOfflineCount++;
      me._clientGold = me.gold; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save: me, reward: { gold: extra }, boostLeft: AD_OFFLINE_DAILY_MAX - me.adOfflineCount });
    }

    /* ---- GET /api/market/info?playerId= ----
     * Chợ vật phẩm: trả giá KC (server là nguồn sự thật) + túi đồ hiện có. */
    if (req.method === 'GET' && url.pathname === '/api/market/info') {
      const pid = url.searchParams.get('playerId') || '';
      if (pid && !requestAuthorizedFor(req, pid)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('market:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const prices = {};
      for (const [id, it] of Object.entries(MARKET_ITEMS)) prices[id] = it.price;
      const framePrices = {};
      for (const [id, f] of Object.entries(FRAMES)) framePrices[id] = { price: f.price, level: f.level };
      const me = pid ? data.players[pid] : null;
      const goldPrices = {};
      if (me) {
        const gps = totalGpsOf(me);
        for (const [id, it] of Object.entries(MARKET_ITEMS)) if (it.goldSecs) goldPrices[id] = goldPriceOf(it, gps);
      }
      const nametagPrices = {};
      for (const [id, t] of Object.entries(NAMETAGS)) nametagPrices[id] = t.price;
      return sendJson(res, 200, { prices, goldPrices, inv: me ? invOf(me) : {}, framePrices, framesOwned: me ? framesOwnedOf(me) : [], nametagPrices, nametagsOwned: me ? nametagsOwnedOf(me) : ['go'] });
    }

    /* ---- POST /api/market/buy {playerId, itemId} ----
     * Mua vật phẩm bằng KC: server trừ KC theo giá server giữ rồi cộng túi
     * đồ. Số dư KC mới đi qua _clientGems để client gộp delta không ghi đè. */
    if (req.method === 'POST' && url.pathname === '/api/market/buy') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('market:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const itemId = String(body.itemId || '');
      const item = MARKET_ITEMS[itemId];
      if (!item) return sendJson(res, 400, { error: 'Vật phẩm không tồn tại' });
      const me = getOrCreatePlayer(playerId, now);
      const inv = invOf(me);
      if (body.currency === 'gold') {
        // Chợ Vàng: trừ VÀNG theo giá gps của chính người mua, vàng bị đốt.
        if (!item.goldSecs) return sendJson(res, 400, { error: 'Vật phẩm này chỉ bán bằng kim cương' });
        const price = goldPriceOf(item, totalGpsOf(me));
        if ((me.gold || 0) < price) {
          return sendJson(res, 400, { error: `Không đủ vàng — vật phẩm này giá ${price.toLocaleString('vi-VN')} vàng theo tốc độ đào của bạn, bạn đang có ${Math.floor(me.gold || 0).toLocaleString('vi-VN')} vàng` });
        }
        me.gold -= price;
        inv[itemId] = (inv[itemId] || 0) + 1;
        me._clientGold = me.gold;
        me._lastSync = now; me.lastSeen = now;
        await persistNow();
        return sendJson(res, 200, { save: me, inv, itemId });
      }
      if ((me.gems || 0) < item.price) {
        return sendJson(res, 400, { error: `Không đủ kim cương — vật phẩm này giá ${item.price} KC, bạn đang có ${Math.floor(me.gems || 0)} KC` });
      }
      me.gems -= item.price;
      inv[itemId] = (inv[itemId] || 0) + 1;
      me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, inv, itemId });
    }

    /* ---- POST /api/market/buy-frame {playerId, frameId} ----
     * Mua đứt khung đại diện bằng KC (con đường thứ hai — con đường đầu là
     * đạt cấp mở khóa). Server chặn mua trùng cả hai nguồn sở hữu. */
    if (req.method === 'POST' && url.pathname === '/api/market/buy-frame') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('market:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const frameId = String(body.frameId || '');
      const frame = FRAMES[frameId];
      if (!frame) return sendJson(res, 400, { error: 'Khung không tồn tại' });
      const me = getOrCreatePlayer(playerId, now);
      if (framesOwnedOf(me).includes(frameId)) {
        return sendJson(res, 400, { error: 'Bạn đã có khung này rồi (đã mở khóa bằng cấp hoặc đã mua trước đó)' });
      }
      if ((me.gems || 0) < frame.price) {
        return sendJson(res, 400, { error: `Không đủ kim cương — khung này giá ${frame.price} KC, bạn đang có ${Math.floor(me.gems || 0)} KC` });
      }
      me.gems -= frame.price;
      if (!Array.isArray(me.framesOwned)) me.framesOwned = [];
      me.framesOwned.push(frameId);
      me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, frameId, framesOwned: framesOwnedOf(me) });
    }

    /* ---- POST /api/market/buy-nametag {playerId, tagId} ----
     * Mua đứt name tag bằng KC (hệ thống 10 cấp, Kien chốt 2026-12-01).
     * Cấp 1 'go' miễn phí nên luôn thuộc sở hữu — mua trùng bị chặn. Đường
     * tiền: trừ KC rồi persistNow ngay như các đường tiền khác. */
    if (req.method === 'POST' && url.pathname === '/api/market/buy-nametag') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('market:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const tagId = String(body.tagId || '');
      const tag = NAMETAGS[tagId];
      if (!tag) return sendJson(res, 400, { error: 'Name tag không tồn tại' });
      const me = getOrCreatePlayer(playerId, now);
      if (nametagsOwnedOf(me).includes(tagId)) {
        return sendJson(res, 400, { error: 'Bạn đã có name tag này rồi' });
      }
      if ((me.gems || 0) < tag.price) {
        return sendJson(res, 400, { error: `Không đủ kim cương — name tag này giá ${tag.price} KC, bạn đang có ${Math.floor(me.gems || 0)} KC` });
      }
      me.gems -= tag.price;
      if (!Array.isArray(me.nametagsOwned)) me.nametagsOwned = [];
      me.nametagsOwned.push(tagId);
      me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save: me, tagId, nametagsOwned: nametagsOwnedOf(me) });
    }

    /* ---- POST /api/market/use {playerId, itemId} ----
     * Dùng vật phẩm trong túi: server kiểm túi, trừ 1 rồi áp hiệu ứng thật.
     * Rương vàng tính theo gps thật như rương ads; x2 thu nhập trả số phút
     * về cho client áp vào boostUntil (cơ chế phía client như boost ads). */
    if (req.method === 'POST' && url.pathname === '/api/market/use') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('market:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const itemId = String(body.itemId || '');
      if (!MARKET_ITEMS[itemId]) return sendJson(res, 400, { error: 'Vật phẩm không tồn tại' });
      const me = getOrCreatePlayer(playerId, now);
      const inv = invOf(me);
      if ((inv[itemId] || 0) < 1) {
        return sendJson(res, 400, { error: 'Bạn không có vật phẩm này trong túi — mua ở chợ trước nhé' });
      }
      const effect = {};
      if (itemId === 'shield4' || itemId === 'shield24') {
        const r = raidStateOf(me, now);
        const dur = itemId === 'shield4' ? 4 * 3600e3 : 24 * 3600e3;
        r.shieldUntil = Math.max(now, r.shieldUntil || 0) + dur;
        effect.shieldUntil = r.shieldUntil;
      } else if (itemId === 'raid_ticket') {
        const r = raidStateOf(me, now);
        r.bonus = (r.bonus || 0) + 1;
        effect.attacksLeft = raidInfoFor(me, now).attacksLeft;
      } else if (itemId === 'spin_ticket') {
        const { wheel } = wheelStateOf(me, now);
        if (wheel.spins >= WHEEL_SPIN_CAP) {
          return sendJson(res, 400, { error: `Bạn đang đầy ${WHEEL_SPIN_CAP} lượt quay rồi — quay bớt rồi dùng vé sau nhé` });
        }
        wheel.spins += 1;
        effect.spins = wheel.spins;
      } else if (itemId === 'boost30') {
        effect.boostMins = 30;
      } else if (itemId === 'gold_chest') {
        const gps = gpsOf(me);
        const reward = Math.min(MARKET_CHEST_CAP, Math.max(AD_CHEST_MIN, Math.round(gps * AD_CHEST_SECONDS)));
        me.gold += reward;
        me._clientGold = me.gold;
        effect.gold = reward;
      }
      inv[itemId] -= 1;
      if (inv[itemId] <= 0) delete inv[itemId];
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, inv, itemId, effect });
    }

    /* ---- GET /api/fund/info?playerId= ----
     * Quỹ Đầu Tư: bảng gói (server giữ) + các khoản gửi của chính người chơi. */
    if (req.method === 'GET' && url.pathname === '/api/fund/info') {
      const pid = url.searchParams.get('playerId') || '';
      if (pid && !requestAuthorizedFor(req, pid)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('fund:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = pid ? data.players[pid] : null;
      return sendJson(res, 200, { fund: me ? fundInfoFor(me, now) : { tiers: FUND_TIERS, maxActive: FUND_MAX_ACTIVE, serverNow: now, deposits: [] } });
    }

    /* ---- POST /api/fund/deposit {playerId, tierId} ----
     * Gửi vàng vào quỹ: server trừ vàng theo gói server giữ, khóa tới
     * matureAt. persistNow vì đây là giao dịch tiền một chiều quan trọng. */
    if (req.method === 'POST' && url.pathname === '/api/fund/deposit') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('fund:' + playerId, 15, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const tierId = String(body.tierId || '');
      const tier = FUND_TIERS[tierId];
      if (!tier) return sendJson(res, 400, { error: 'Gói đầu tư không tồn tại' });
      const me = getOrCreatePlayer(playerId, now);
      const f = fundStateOf(me);
      if (f.deposits.length >= FUND_MAX_ACTIVE) {
        return sendJson(res, 400, { error: `Bạn đang có ${FUND_MAX_ACTIVE} khoản gửi chạy cùng lúc rồi — chờ một khoản đáo hạn đã nhé` });
      }
      if ((me.gold || 0) < tier.amount) {
        return sendJson(res, 400, { error: `Không đủ vàng — gói này cần ${tier.amount.toLocaleString('vi-VN')} vàng, bạn đang có ${Math.floor(me.gold || 0).toLocaleString('vi-VN')} vàng` });
      }
      me.gold -= tier.amount;
      const dep = {
        id: 'fd_' + now.toString(36) + Math.random().toString(36).slice(2, 8),
        tierId, amount: tier.amount, kc: tier.kc, item: tier.item || null,
        startAt: now, matureAt: now + tier.days * 86400e3,
      };
      f.deposits.push(dep);
      me._clientGold = me.gold;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save: me, fund: fundInfoFor(me, now), deposit: dep });
    }

    /* ---- POST /api/fund/claim {playerId, depositId} ----
     * Đáo hạn: trả NGUYÊN GỐC vàng + lãi KC (+ vật phẩm nếu gói có) — server
     * kiểm matureAt bằng giờ server, nhận xong xóa khoản (không nhận 2 lần). */
    if (req.method === 'POST' && url.pathname === '/api/fund/claim') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('fund:' + playerId, 15, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const f = fundStateOf(me);
      const idx = f.deposits.findIndex((d) => d.id === String(body.depositId || ''));
      if (idx < 0) return sendJson(res, 400, { error: 'Không tìm thấy khoản gửi này' });
      const dep = f.deposits[idx];
      if (now < dep.matureAt) {
        const leftH = Math.ceil((dep.matureAt - now) / 3600e3);
        return sendJson(res, 400, { error: `Khoản gửi chưa đáo hạn — còn khoảng ${leftH} giờ nữa` });
      }
      f.deposits.splice(idx, 1);
      me.gold = (me.gold || 0) + dep.amount;
      me.gems = (me.gems || 0) + (dep.kc || 0);
      if (dep.item) { const inv = invOf(me); inv[dep.item] = (inv[dep.item] || 0) + 1; }
      me._clientGold = me.gold;
      me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { save: me, fund: fundInfoFor(me, now), claimed: { gold: dep.amount, kc: dep.kc || 0, item: dep.item || null }, inv: invOf(me) });
    }

    /* ---- POST /api/level-claim {playerId, level} ----
     * Nhận thưởng MỐC CẤP người chơi (10/20/.../100): server tự tính cấp
     * thật từ totalEarned của chính mình (không tin client khai), mốc phải
     * có thưởng, cấp phải đạt, và mỗi mốc chỉ nhận 1 lần (levelClaims). */
    if (req.method === 'POST' && url.pathname === '/api/level-claim') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('level:' + playerId, 15, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const level = Math.floor(Number(body.level));
      const reward = LEVEL_MILESTONE_REWARDS[level];
      if (!reward) return sendJson(res, 400, { error: 'Mốc cấp không hợp lệ' });
      const me = getOrCreatePlayer(playerId, now);
      if (!Array.isArray(me.levelClaims)) me.levelClaims = [];
      if (me.levelClaims.includes(level)) {
        return sendJson(res, 400, { error: 'Bạn đã nhận thưởng mốc cấp này rồi' });
      }
      const myLevel = playerLevelOf(me.totalEarned);
      if (myLevel < level) {
        return sendJson(res, 400, { error: `Bạn mới cấp ${myLevel} — đạt cấp ${level} mới nhận được mốc này` });
      }
      me.gold += reward.gold;
      me.gems += reward.gems;
      me.levelClaims.push(level);
      me.levelClaims.sort((a, b) => a - b);
      me._clientGold = me.gold; me._clientGems = me.gems; // client nhận số dư mới trong đáp, gộp delta giữ khoản cộng này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, { save: me, reward, playerLevel: myLevel });
    }

    /* ================= PvP — ĐỘT KÍCH MỎ (bất đồng bộ) =================
     * Tấn công mỏ của người chơi khác lúc họ vắng mặt. Server chọn đối
     * thủ, server tung xúc xắc theo sức mạnh 2 bên + số chạm rush 10
     * giây của người tấn công (client gửi, server kẹp tối đa 100).
     * Thắng = CHUYỂN vàng của đối thủ sang mình (không in vàng mới,
     * không cộng totalEarned), đối thủ nhận khiên 4 giờ + quyền phản
     * công trong 24 giờ. Tân thủ (tổng đào < 100.000) được miễn nhiễm. */
    if (req.method === 'GET' && url.pathname === '/api/raid/info') {
      const pid = url.searchParams.get('playerId') || '';
      if (!pid) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, pid)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      const me = getOrCreatePlayer(pid, now);
      return sendJson(res, 200, raidInfoFor(me, now));
    }

    if (req.method === 'POST' && url.pathname === '/api/raid/scout') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('raid:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const myRaid = raidStateOf(me, now);
      if (myRaid.used >= RAID_DAILY_MAX + (myRaid.bonus || 0)) {
        return sendJson(res, 400, { error: `Bạn đã hết lượt đột kích hôm nay (${RAID_DAILY_MAX} lượt/ngày) — mai quay lại nhé` });
      }
      const myEarned = me.totalEarned || 0;
      const attackedRecently = new Set(myRaid.log.filter((e) => e.kind === 'attack' && e.otherId && now - e.t < RAID_PAIR_COOLDOWN_MS).map((e) => e.otherId));
      /* Tìm đối thủ theo BẬC nới lỏng dần (sửa lỗi "không tìm được đối thủ"
       * 2026-12-01): game ít người chơi, hồ đạt chuẩn cũ (≥50k vàng + ngoài
       * khiên + chưa bị mình đánh 24h) rất hay cạn hẳn. Các bảo vệ CỨNG
       * không bao giờ nới: không đánh chính mình, tân thủ < 100k tổng đào
       * miễn nhiễm, và KHIÊN luôn chặn (người ta đã trả KC/ads lấy khiên).
       * Bậc 1: chuẩn cũ + dải sức mạnh 0,2×–5×. Bậc 2: chuẩn cũ, bỏ dải.
       * Bậc 3: hạ sàn vàng xuống 20k. Bậc 4: sàn 5k + bỏ cooldown cặp
       * (nạn nhân vẫn nhận khiên 4h sau trận nên không bị farm liên tục). */
      const baseOk = (p) => p && p.playerId !== playerId
        && (p.totalEarned || 0) >= RAID_MIN_TARGET_EARNED
        && !(p.raid && (p.raid.shieldUntil || 0) > now);
      const scoutTiers = [
        { gold: RAID_MIN_TARGET_GOLD, cooldown: true, band: true },
        { gold: RAID_MIN_TARGET_GOLD, cooldown: true, band: false },
        { gold: RAID_TARGET_GOLD_TIER2, cooldown: true, band: false },
        { gold: RAID_TARGET_GOLD_TIER3, cooldown: false, band: false },
      ];
      let candidates = [];
      for (const t of scoutTiers) {
        candidates = Object.values(data.players).filter((p) => baseOk(p)
          && (p.gold || 0) >= t.gold
          && (!t.cooldown || !attackedRecently.has(p.playerId))
          && (!t.band || ((p.totalEarned || 0) >= myEarned * 0.2 && (p.totalEarned || 0) <= Math.max(myEarned * 5, 500000))));
        if (candidates.length > 0) break;
      }
      if (candidates.length === 0) {
        /* Hồ người thật cạn -> mỏ NPC dự phòng (Kien chốt 01/12, sau khi số
         * liệu live cho thấy 49/52 người đủ điều kiện đang bật khiên và 3
         * người còn lại đều giữ <5k vàng): nút đột kích không bao giờ "chết",
         * vẫn tốn lượt ngày, thắng nhận vàng hệ thống trần 50k. Chỉ vào đây
         * khi cả 4 bậc đều rỗng — có đối thủ thật là luôn ưu tiên người thật. */
        const myGps = raidPowerOf(me).gps;
        const npcGps = Math.max(2, myGps * (0.7 + Math.random() * 0.6));
        myRaid.pending = { targetId: RAID_NPC_ID, npcGps, expires: now + 90000 };
        await persist();
        const npcEarned = Math.floor(npcGps * 36000);
        return sendJson(res, 200, {
          opponent: {
            name: 'Mỏ vô chủ',
            npc: true,
            level: playerLevelOf(npcEarned),
            totalEarned: npcEarned,
            goldBand: Math.floor(npcStealOf(myGps) / 100) * 100,
            power: Math.round(npcGps * 10 * 1.15 + 20),
          },
          myPower: Math.round(myGps * 10),
          ...raidInfoFor(me, now),
        });
      }
      const target = candidates[Math.floor(Math.random() * candidates.length)];
      myRaid.pending = { targetId: target.playerId, expires: now + 90000 };
      await persist();
      const dp = raidPowerOf(target);
      return sendJson(res, 200, {
        opponent: {
          name: playerDisplayName(target),
          level: playerLevelOf(target.totalEarned),
          totalEarned: Math.floor(target.totalEarned),
          goldBand: Math.floor((target.gold || 0) / 10000) * 10000,
          power: Math.round(dp.gps * 10 * 1.15 + 20 * dp.tap),
        },
        myPower: Math.round(raidPowerOf(me).gps * 10),
        ...raidInfoFor(me, now),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/raid/attack') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('raid:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const myRaid = raidStateOf(me, now);
      if (myRaid.used >= RAID_DAILY_MAX + (myRaid.bonus || 0)) {
        return sendJson(res, 400, { error: `Bạn đã hết lượt đột kích hôm nay (${RAID_DAILY_MAX} lượt/ngày) — mai quay lại nhé` });
      }
      const pending = myRaid.pending;
      if (!pending || pending.expires < now) {
        return sendJson(res, 400, { error: 'Lượt tìm đối thủ đã hết hạn — hãy tìm lại đối thủ mới' });
      }
      const target = data.players[pending.targetId];
      myRaid.pending = null;
      if (pending.targetId === RAID_NPC_ID) {
        // Đánh mỏ NPC dự phòng: không nạn nhân, không khiên, không phản công.
        myRaid.used += 1;
        const { win, steal } = resolveNpcRaid(me, pending.npcGps, body.taps);
        myRaid.stats.atk += 1;
        if (win) {
          myRaid.stats.atkWin += 1; myRaid.stats.stolen += steal;
          me.gold += steal; me._clientGold = me.gold;
        }
        const entryId = now.toString(36) + Math.random().toString(36).slice(2, 7);
        raidLogPush(me, { id: entryId + 'a', t: now, kind: 'attack', win, gold: steal, name: 'Mỏ vô chủ', otherId: RAID_NPC_ID });
        await persist();
        return sendJson(res, 200, { win, steal, gold: me.gold, opponentName: 'Mỏ vô chủ', npc: true, ...raidInfoFor(me, now) });
      }
      if (!target) { await persist(); return sendJson(res, 400, { error: 'Đối thủ không còn tồn tại' }); }
      const tRaid = raidStateOf(target, now);
      if ((tRaid.shieldUntil || 0) > now) {
        await persist();
        return sendJson(res, 400, { error: 'Đối thủ vừa dựng khiên bảo vệ — hãy tìm đối thủ khác' });
      }
      if ((target.gold || 0) < 1000) {
        await persist();
        return sendJson(res, 400, { error: 'Đối thủ không còn đủ vàng để cướp — hãy tìm đối thủ khác' });
      }
      myRaid.used += 1;
      const { win, steal } = resolveRaid(me, target, body.taps, now);
      myRaid.stats.atk += 1; tRaid.stats.def += 1;
      if (win) { myRaid.stats.atkWin += 1; myRaid.stats.stolen += steal; tRaid.stats.lost += steal; }
      else { tRaid.stats.defWin += 1; }
      const entryId = now.toString(36) + Math.random().toString(36).slice(2, 7);
      if (win) {
        target.gold -= steal;
        me.gold += steal;
        me._clientGold = me.gold; // đồng bộ số dư mới cho client của người tấn công
        tRaid.shieldUntil = now + RAID_SHIELD_MS;
      }
      raidLogPush(me, { id: entryId + 'a', t: now, kind: 'attack', win, gold: steal, name: playerDisplayName(target), otherId: target.playerId });
      raidLogPush(target, { id: entryId, t: now, kind: 'defense', win: !win, gold: steal, name: playerDisplayName(me), otherId: me.playerId, revengeUsed: false });
      await persist();
      return sendJson(res, 200, { win, steal, gold: me.gold, opponentName: playerDisplayName(target), ...raidInfoFor(me, now) });
    }

    if (req.method === 'POST' && url.pathname === '/api/raid/revenge') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('raid:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const myRaid = raidStateOf(me, now);
      const entry = myRaid.log.find((e) => e.id === String(body.logId || '') && e.kind === 'defense' && !e.win && !e.revengeUsed);
      if (!entry) return sendJson(res, 400, { error: 'Lượt phản công này không còn hiệu lực' });
      if (now - entry.t >= RAID_PAIR_COOLDOWN_MS) {
        return sendJson(res, 400, { error: 'Đã quá 24 giờ — không phản công được nữa' });
      }
      const target = data.players[entry.otherId];
      if (!target) return sendJson(res, 400, { error: 'Đối thủ không còn tồn tại' });
      const tRaid = raidStateOf(target, now);
      if ((target.gold || 0) < 1000) {
        return sendJson(res, 400, { error: 'Đối thủ không còn đủ vàng để cướp lại' });
      }
      entry.revengeUsed = true; // phản công xuyên khiên, không tốn lượt ngày, mỗi vụ chỉ 1 lần
      const { win, steal } = resolveRaid(me, target, body.taps, now);
      myRaid.stats.rev += 1; tRaid.stats.def += 1;
      if (win) { myRaid.stats.revWin += 1; myRaid.stats.stolen += steal; tRaid.stats.lost += steal; }
      else { tRaid.stats.defWin += 1; }
      if (win) {
        target.gold -= steal;
        me.gold += steal;
        me._clientGold = me.gold;
        tRaid.shieldUntil = now + RAID_SHIELD_MS;
      }
      raidLogPush(me, { id: entry.id + 'r', t: now, kind: 'revenge', win, gold: steal, name: playerDisplayName(target), otherId: target.playerId });
      raidLogPush(target, { id: entry.id + 'd', t: now, kind: 'defense', win: !win, gold: steal, name: playerDisplayName(me), otherId: me.playerId, revengeUsed: false });
      await persist();
      return sendJson(res, 200, { win, steal, gold: me.gold, opponentName: playerDisplayName(target), ...raidInfoFor(me, now) });
    }

    /* ---- GET /api/island/info?playerId= ----
     * Trạng thái Đảo Vàng + Vòng quay của người chơi; lần gọi đầu ngày mới
     * (giờ VN) tự cấp 3 lượt quay free (wheelStateOf) và lưu lại. */
    if (req.method === 'GET' && url.pathname === '/api/island/info') {
      const playerId = String(url.searchParams.get('playerId') || '');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('island:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      await settleIslandRaceIfNeeded(now); // chốt sổ đua top tuần cũ nếu vừa sang tuần mới
      const me = getOrCreatePlayer(playerId, now);
      const { rolled } = wheelStateOf(me, now);
      islandStateOf(me);
      if (rolled) await persist();
      return sendJson(res, 200, islandInfoFor(me, now));
    }

    /* ---- POST /api/island/ad-spin {playerId} ----
     * Client gọi SAU khi AdsGram xác nhận xem hết ads (mức tin cậy như ads
     * KC sẵn có); server chỉ đếm số lượt/ngày (tối đa 5) và trần tích lũy. */
    if (req.method === 'POST' && url.pathname === '/api/island/ad-spin') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('wheel:' + playerId, 15, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      await settleIslandRaceIfNeeded(now); // chốt sổ đua top tuần cũ nếu vừa sang tuần mới
      const me = getOrCreatePlayer(playerId, now);
      const { wheel } = wheelStateOf(me, now);
      if (wheel.adUsed >= WHEEL_AD_SPINS_MAX) {
        return sendJson(res, 400, { error: `Hôm nay bạn đã lấy tối đa ${WHEEL_AD_SPINS_MAX} lượt quay bằng ads rồi` });
      }
      if (wheel.spins >= WHEEL_SPIN_CAP) {
        return sendJson(res, 400, { error: 'Bạn đang giữ nhiều lượt quay quá — quay bớt rồi quay lại nhé' });
      }
      wheel.adUsed += 1;
      wheel.spins += 1;
      await persist();
      return sendJson(res, 200, { spins: wheel.spins, adUsed: wheel.adUsed, adMax: WHEEL_AD_SPINS_MAX });
    }

    /* ---- POST /api/island/spin {playerId} ----
     * Quay 1 lượt: SERVER tung ô theo trọng số, áp kết quả ngay (vàng/KC
     * theo gps thật + trần; khiên/lượt đột kích dùng chung state raid; cướp
     * vàng + phá đảo nhắm người chơi thật theo luật đột kích). Client chỉ
     * chạy hoạt ảnh dừng ở ô server trả về (segment). */
    if (req.method === 'POST' && url.pathname === '/api/island/spin') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('wheel:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      await settleIslandRaceIfNeeded(now); // chốt sổ đua top tuần cũ nếu vừa sang tuần mới
      const me = getOrCreatePlayer(playerId, now);
      const { wheel } = wheelStateOf(me, now);
      if (wheel.spins <= 0) {
        return sendJson(res, 400, { error: 'Hết lượt quay rồi — xem ads lấy thêm lượt hoặc mai quay lại nhé' });
      }
      wheel.spins -= 1;
      const gps = gpsOf(me);
      const goldByGps = (secs, min, cap) => Math.min(cap, Math.max(min, Math.round(gps * secs)));
      let roll = Math.random() * 100;
      let segIdx = WHEEL_SEGMENTS.length - 1;
      for (let i = 0; i < WHEEL_SEGMENTS.length; i++) {
        roll -= WHEEL_SEGMENTS[i].weight;
        if (roll < 0) { segIdx = i; break; }
      }
      const seg = WHEEL_SEGMENTS[segIdx];
      const result = { segment: segIdx, key: seg.key, gold: 0, gems: 0, targetName: '', building: '' };
      const fallbackGold = () => { // ô PvP mà không có đối thủ hợp lệ -> đổi thành vàng nhỏ
        result.key = 'gold_small';
        result.gold = goldByGps(120, 2000, 100000);
        me.gold += result.gold;
      };
      if (seg.key === 'gold_small') { result.gold = goldByGps(120, 2000, 100000); me.gold += result.gold; }
      else if (seg.key === 'gold_big') { result.gold = goldByGps(600, 10000, 400000); me.gold += result.gold; }
      else if (seg.key === 'jackpot') { result.gold = goldByGps(3000, 50000, 1000000); me.gold += result.gold; }
      else if (seg.key === 'gems_30') { result.gems = 30; me.gems += 30; }
      else if (seg.key === 'gems_100') { result.gems = 100; me.gems += 100; }
      else if (seg.key === 'shield') {
        const r = raidStateOf(me, now);
        r.shieldUntil = Math.max(r.shieldUntil || 0, now + RAID_SHIELD_MS);
        result.shieldUntil = r.shieldUntil;
      }
      else if (seg.key === 'raid_ticket') {
        const r = raidStateOf(me, now);
        r.bonus = (r.bonus || 0) + 1; // +1 lượt đánh hôm nay (cộng dồn được cả khi chưa đánh lượt nào)
      }
      else if (seg.key === 'steal') {
        const candidates = Object.values(data.players).filter((q) => q && q.playerId !== playerId
          && (q.totalEarned || 0) >= RAID_MIN_TARGET_EARNED
          && (q.gold || 0) >= RAID_MIN_TARGET_GOLD
          && (raidStateOf(q, now).shieldUntil || 0) <= now);
        if (!candidates.length) fallbackGold();
        else {
          const target = candidates[Math.floor(Math.random() * candidates.length)];
          const tRaid = raidStateOf(target, now);
          let steal = Math.floor(Math.min(RAID_STEAL_PCT * (target.gold || 0), 0.02 * (me.totalEarned || 0) + 50000, 1000000));
          steal = Math.max(0, Math.min(steal, Math.floor(target.gold || 0)));
          const myRaid = raidStateOf(me, now);
          const entryId = 'w' + now.toString(36) + Math.floor(Math.random() * 1e6).toString(36);
          target.gold -= steal;
          me.gold += steal;
          result.gold = steal;
          result.targetName = playerDisplayName(target);
          myRaid.stats.atk += 1; myRaid.stats.atkWin += 1; myRaid.stats.stolen += steal;
          tRaid.stats.def += 1; tRaid.stats.lost += steal;
          tRaid.shieldUntil = now + RAID_SHIELD_MS;
          raidLogPush(me, { id: entryId + 'a', t: now, kind: 'attack', win: true, gold: steal, name: playerDisplayName(target), otherId: target.playerId });
          raidLogPush(target, { id: entryId, t: now, kind: 'defense', win: false, gold: steal, name: playerDisplayName(me), otherId: me.playerId, revengeUsed: false });
        }
      }
      else if (seg.key === 'attack') {
        const candidates = Object.values(data.players).filter((q) => q && q.playerId !== playerId
          && islandTotalLevels(q) >= 3
          && (raidStateOf(q, now).shieldUntil || 0) <= now);
        if (!candidates.length) fallbackGold();
        else {
          const target = candidates[Math.floor(Math.random() * candidates.length)];
          const tIsl = islandStateOf(target);
          const built = tIsl.buildings.map((lvl, i) => (lvl >= 1 ? i : -1)).filter((i) => i >= 0);
          const b = built[Math.floor(Math.random() * built.length)];
          tIsl.buildings[b] -= 1;
          result.gold = goldByGps(180, 5000, 150000);
          me.gold += result.gold;
          result.targetName = playerDisplayName(target);
          result.building = ISLAND_BUILDINGS[b].name;
          islandLogPush(me, { t: now, kind: 'attack', name: playerDisplayName(target), building: ISLAND_BUILDINGS[b].name, gold: result.gold });
          islandLogPush(target, { t: now, kind: 'smashed', name: playerDisplayName(me), building: ISLAND_BUILDINGS[b].name, gold: 0 });
        }
      }
      me._clientGold = me.gold; me._clientGems = me.gems; // gộp delta giữ các khoản server cộng/trừ này
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, {
        segment: result.segment,
        key: result.key,
        rewardGold: result.gold,   // phần thưởng của lượt quay này (khác gold = số dư bên dưới)
        rewardGems: result.gems,
        targetName: result.targetName,
        building: result.building,
        shieldUntil: result.shieldUntil || 0,
        spins: wheel.spins,
        gold: me.gold,
        gems: me.gems,
        island: islandInfoFor(me, now),
        raid: raidInfoFor(me, now),
      });
    }

    /* ---- POST /api/island/build {playerId, building} ----
     * Nâng 1 công trình +1 cấp: server tự tính giá theo đảo/cấp hiện tại,
     * trừ vàng thật rồi mới tăng cấp (client không khai giá được). Đủ 5
     * công trình cấp 5 -> hoàn thành đảo: trả thưởng, qua đảo tiếp theo
     * với bảng giá x3,5. */
    if (req.method === 'POST' && url.pathname === '/api/island/build') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('island:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const b = Math.floor(Number(body.building));
      if (!(b >= 0 && b < ISLAND_BUILDINGS.length)) {
        return sendJson(res, 400, { error: 'Công trình không hợp lệ' });
      }
      await settleIslandRaceIfNeeded(now); // chốt sổ đua top tuần cũ nếu vừa sang tuần mới
      const me = getOrCreatePlayer(playerId, now);
      const isl = islandStateOf(me);
      const lvl = isl.buildings[b];
      if (lvl >= ISLAND_MAX_LEVEL) {
        return sendJson(res, 400, { error: 'Công trình này đã đạt cấp tối đa rồi' });
      }
      const cost = islandCost(isl.no, b, lvl);
      if ((me.gold || 0) < cost) {
        return sendJson(res, 400, { error: `Chưa đủ vàng — nâng ${ISLAND_BUILDINGS[b].name} lên cấp ${lvl + 1} cần ${fmtGoldVN(cost)} vàng` });
      }
      me.gold -= cost;
      isl.buildings[b] = lvl + 1;
      const wkRace = islandWeekOf(me, now); // +1 điểm Đua Top Đảo cho tuần này
      wkRace.score += 1; wkRace.at = now;
      let completed = false;
      let reward = null;
      if (isl.buildings.every((v) => v >= ISLAND_MAX_LEVEL)) {
        completed = true;
        reward = { gold: 200000 * isl.no, gems: 400 * isl.no };
        me.gold += reward.gold;
        me.gems += reward.gems;
        islandLogPush(me, { t: now, kind: 'complete', name: '', building: '', gold: reward.gold });
        isl.no += 1;
        isl.buildings = [0, 0, 0, 0, 0];
      }
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persist();
      return sendJson(res, 200, {
        ok: true, cost, completed, reward,
        gold: me.gold, gems: me.gems,
        island: islandInfoFor(me, now),
      });
    }

    /* ---- GET /api/garden/info?playerId= ----
     * Trạng thái Vườn Khoáng; thợ vườn (ô có auto) được xử lý lười tại đây:
     * thu các vụ đã chín trong cửa sổ 6h + gieo lại bằng vàng của người
     * chơi, kết quả trả kèm ở autoCollected để client báo cho người chơi. */
    if (req.method === 'GET' && url.pathname === '/api/garden/info') {
      const playerId = String(url.searchParams.get('playerId') || '');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      await settleGardenRaceIfNeeded(now); // chốt sổ đua vườn tuần cũ nếu vừa sang tuần mới
      const auto = gardenAutoProcess(me, now);
      if (auto.cycles > 0) {
        me._clientGold = me.gold; me._clientGems = me.gems;
        me._lastSync = now; me.lastSeen = now;
        await persistNow();
      }
      return sendJson(res, 200, { ...gardenInfoFor(me, now), autoCollected: auto, gold: me.gold, gems: me.gems });
    }

    /* ---- POST /api/garden/plant {playerId, plot, seedId} ----
     * Gieo 1 hạt vào ô trống đã mở: server giữ giá hạt + thời gian lớn,
     * trừ vàng thật ngay khi gieo. */
    if (req.method === 'POST' && url.pathname === '/api/garden/plant') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const plot = Math.floor(Number(body.plot));
      const seed = gardenSeedOf(String(body.seedId || ''));
      if (!(plot >= 0 && plot < GARDEN_MAX_PLOTS)) return sendJson(res, 400, { error: 'Ô đất không hợp lệ' });
      if (!seed) return sendJson(res, 400, { error: 'Loại hạt không hợp lệ' });
      const me = getOrCreatePlayer(playerId, now);
      const auto = gardenAutoProcess(me, now);
      if (auto.cycles > 0) { me._clientGold = me.gold; me._clientGems = me.gems; }
      const g = gardenStateOf(me);
      if (plot >= g.unlocked) return sendJson(res, 400, { error: 'Ô này chưa mở — mở ô trước đã' });
      const pl = g.plots[plot];
      if (pl.seedId) return sendJson(res, 400, { error: 'Ô này đang có khoáng đang lớn rồi' });
      if ((me.gold || 0) < seed.cost) {
        return sendJson(res, 400, { error: `Chưa đủ vàng — ${seed.name} cần ${fmtGoldVN(seed.cost)} vàng` });
      }
      me.gold -= seed.cost;
      pl.seedId = seed.id;
      pl.plantedAt = now;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/harvest {playerId, plot} ----
     * Thu hoạch 1 ô đã chín (server kiểm tra readyAt thật): nhận 100%
     * sản lượng theo cấp ô. */
    if (req.method === 'POST' && url.pathname === '/api/garden/harvest') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const plot = Math.floor(Number(body.plot));
      if (!(plot >= 0 && plot < GARDEN_MAX_PLOTS)) return sendJson(res, 400, { error: 'Ô đất không hợp lệ' });
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      const pl = g.plots[plot];
      if (!pl.seedId) return sendJson(res, 400, { error: 'Ô này đang trống' });
      const seed = gardenSeedOf(pl.seedId);
      if (now < pl.plantedAt + seed.growMs) {
        return sendJson(res, 400, { error: 'Khoáng chưa chín — chờ thêm chút nữa nhé' });
      }
      const rewardGold = gardenYieldGold(seed, totalGpsOf(me), pl.level, g.fieldLevel);
      const rewardGems = seed.gems;
      me.gold += rewardGold;
      me.gems += rewardGems;
      gardenRaceAddScore(me, now, rewardGold); // điểm đua vườn tuần
      // QUAN TRỌNG: gardenRaceAddScore gọi gardenStateOf → mảng ô bị dựng
      // lại thành object MỚI, nên `pl` ở trên đã thành object mồ côi — gán
      // vào nó không đổi được state thật (đây là lỗi "thu hoạch cộng vàng
      // vô hạn" của 1.6.31). Phải lấy lại ô từ state hiện hành rồi mới xóa.
      const plNow = gardenStateOf(me).plots[plot];
      plNow.seedId = null;
      plNow.plantedAt = 0;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, rewardGold, rewardGems, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/harvest-all {playerId} ----
     * Thu tay TẤT CẢ ô đã chín (100% sản lượng), kể cả ô có thợ vườn mà
     * thợ chưa dọn tới (ngoài cửa sổ 6h). */
    if (req.method === 'POST' && url.pathname === '/api/garden/harvest-all') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      const gps = totalGpsOf(me);
      let rewardGold = 0, rewardGems = 0, count = 0;
      for (let i = 0; i < g.unlocked; i++) {
        const pl = g.plots[i];
        if (!pl.seedId) continue;
        const seed = gardenSeedOf(pl.seedId);
        if (now < pl.plantedAt + seed.growMs) continue;
        rewardGold += gardenYieldGold(seed, gps, pl.level, g.fieldLevel);
        rewardGems += seed.gems;
        count++;
        pl.seedId = null;
        pl.plantedAt = 0;
      }
      if (count === 0) return sendJson(res, 400, { error: 'Chưa có ô nào chín để thu hoạch' });
      me.gold += rewardGold;
      me.gems += rewardGems;
      gardenRaceAddScore(me, now, rewardGold); // điểm đua vườn tuần
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, rewardGold, rewardGems, count, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/upgrade {playerId, plot} ----
     * Nâng cấp 1 ô (+1 cấp, tối đa cấp 5): sản lượng của ô ×(1 + 0,5/cấp). */
    if (req.method === 'POST' && url.pathname === '/api/garden/upgrade') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const plot = Math.floor(Number(body.plot));
      if (!(plot >= 0 && plot < GARDEN_MAX_PLOTS)) return sendJson(res, 400, { error: 'Ô đất không hợp lệ' });
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      if (plot >= g.unlocked) return sendJson(res, 400, { error: 'Ô này chưa mở — mở ô trước đã' });
      const pl = g.plots[plot];
      if (pl.level >= GARDEN_PLOT_MAX_LEVEL) return sendJson(res, 400, { error: 'Ô này đã đạt cấp tối đa rồi' });
      const cost = GARDEN_UPGRADE_COSTS[pl.level - 1];
      if ((me.gold || 0) < cost) {
        return sendJson(res, 400, { error: `Chưa đủ vàng — nâng ô lên cấp ${pl.level + 1} cần ${fmtGoldVN(cost)} vàng` });
      }
      me.gold -= cost;
      pl.level += 1;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, cost, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/keeper {playerId, plot} ----
     * Thuê thợ vườn cho 1 ô (một lần, vĩnh viễn): thợ tự thu khi chín và
     * gieo lại cùng loại hạt nếu đủ tiền hạt — sản lượng thợ thu = 50%. */
    if (req.method === 'POST' && url.pathname === '/api/garden/keeper') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const plot = Math.floor(Number(body.plot));
      if (!(plot >= 0 && plot < GARDEN_MAX_PLOTS)) return sendJson(res, 400, { error: 'Ô đất không hợp lệ' });
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      if (plot >= g.unlocked) return sendJson(res, 400, { error: 'Ô này chưa mở — mở ô trước đã' });
      const pl = g.plots[plot];
      if (pl.auto) return sendJson(res, 400, { error: 'Ô này đã có thợ vườn rồi' });
      if ((me.gold || 0) < GARDEN_KEEPER_COST) {
        return sendJson(res, 400, { error: `Chưa đủ vàng — thuê thợ vườn cần ${fmtGoldVN(GARDEN_KEEPER_COST)} vàng` });
      }
      me.gold -= GARDEN_KEEPER_COST;
      pl.auto = true;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, cost: GARDEN_KEEPER_COST, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/unlock {playerId} ----
     * Mở ô đất tiếp theo (giá server giữ, tăng dần theo số ô). */
    if (req.method === 'POST' && url.pathname === '/api/garden/unlock') {
      const body = await readBody(req);
      if (!body.playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      const playerId = String(body.playerId);
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      if (g.unlocked >= GARDEN_MAX_PLOTS) return sendJson(res, 400, { error: 'Bạn đã mở hết các ô đất rồi' });
      const cost = GARDEN_UNLOCK_COSTS[g.unlocked - GARDEN_FREE_PLOTS];
      if ((me.gold || 0) < cost) {
        return sendJson(res, 400, { error: `Chưa đủ vàng — mở ô mới cần ${fmtGoldVN(cost)} vàng` });
      }
      me.gold -= cost;
      g.unlocked += 1;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, cost, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- POST /api/garden/field-upgrade {playerId} ----
     * Nâng CẤP RUỘNG toàn vườn (+1 cấp, tối đa 10): mọi ô hưởng +30%
     * sản lượng/cấp. Giá theo GARDEN_FIELD_COSTS, server giữ giá thật. */
    if (req.method === 'POST' && url.pathname === '/api/garden/field-upgrade') {
      const body = await readBody(req).catch(() => null);
      const playerId = String((body && body.playerId) || '');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + playerId, 30, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const me = getOrCreatePlayer(playerId, now);
      const g = gardenStateOf(me);
      if (g.fieldLevel >= GARDEN_FIELD_MAX_LEVEL) {
        return sendJson(res, 400, { error: 'Ruộng đã đạt cấp tối đa' });
      }
      const cost = GARDEN_FIELD_COSTS[g.fieldLevel - 1];
      if ((me.gold || 0) < cost) {
        return sendJson(res, 400, { error: `Chưa đủ vàng để nâng cấp ruộng (cần ${cost.toLocaleString('vi-VN')} vàng)` });
      }
      me.gold -= cost;
      g.fieldLevel += 1;
      me._clientGold = me.gold; me._clientGems = me.gems;
      me._lastSync = now; me.lastSeen = now;
      await persistNow();
      return sendJson(res, 200, { ok: true, cost, fieldLevel: g.fieldLevel, gold: me.gold, gems: me.gems, garden: gardenInfoFor(me, now) });
    }

    /* ---- GET /api/garden/race?playerId= ----
     * Bảng Đua Top Vườn tuần này: điểm = tổng giá trị vàng thu hoạch trong
     * tuần (từ 00:00 thứ Hai giờ VN), Top 10 + hạng của mình + quán quân
     * tuần trước. Lần gọi đầu tiên của tuần mới chốt sổ và trả thưởng
     * tuần cũ trước (settleGardenRaceIfNeeded). */
    if (req.method === 'GET' && url.pathname === '/api/garden/race') {
      const playerId = String(url.searchParams.get('playerId') || '');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('garden:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      await settleGardenRaceIfNeeded(now);
      const { key, endsAt } = weekMondayOf(now);
      const rows = gardenRaceRowsFor(key);
      const pub = (r, i) => ({ rank: i + 1, name: r.name, score: r.score, me: r.playerId === playerId });
      const myIdx = rows.findIndex((r) => r.playerId === playerId);
      return sendJson(res, 200, {
        weekKey: key,
        endsAt,
        prizes: [1, 2, 3, 4].map((r) => ({ rank: r, gold: gardenRacePrizeFor(r).gold, gems: gardenRacePrizeFor(r).gems })),
        top: rows.slice(0, 10).map(pub),
        own: myIdx >= 0 ? pub(rows[myIdx], myIdx) : null,
        total: rows.length,
        lastWeek: data.gardenRace && data.gardenRace.last ? data.gardenRace.last : null,
      });
    }

    /* ---- GET /api/island/race?playerId= ----
     * Bảng Đua Top Đảo tuần này: điểm = số cấp công trình đã xây trong
     * tuần (từ 00:00 thứ Hai giờ VN), Top 10 + hạng của mình + danh sách
     * quán quân tuần trước. Lần gọi đầu tiên của tuần mới chốt sổ và trả
     * thưởng tuần cũ trước (settleIslandRaceIfNeeded). */
    if (req.method === 'GET' && url.pathname === '/api/island/race') {
      const playerId = String(url.searchParams.get('playerId') || '');
      if (!playerId) return sendJson(res, 400, { error: 'Thiếu playerId' });
      if (!requestAuthorizedFor(req, playerId)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('island:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      await settleIslandRaceIfNeeded(now);
      const { key, endsAt } = weekMondayOf(now);
      const rows = raceRowsFor(key);
      const pub = (r, i) => ({ rank: i + 1, name: r.name, islandNo: r.islandNo, score: r.score, me: r.playerId === playerId });
      const myIdx = rows.findIndex((r) => r.playerId === playerId);
      return sendJson(res, 200, {
        weekKey: key,
        endsAt,
        prizes: [1, 2, 3, 4, 11].map((r) => ({ rank: r, gold: islandRacePrizeFor(r).gold, gems: islandRacePrizeFor(r).gems })),
        joinPrize: ISLAND_RACE_JOIN,
        top: rows.slice(0, 10).map(pub),
        own: myIdx >= 0 ? pub(rows[myIdx], myIdx) : null,
        total: rows.length,
        lastWeek: data.islandRace && data.islandRace.last ? data.islandRace.last : null,
      });
    }

    /* ---- GET /api/owner/top-players (chỉ chủ game) ----
     * Bản ĐẦY ĐỦ của bảng xếp hạng dành riêng cho chủ game: kèm playerId,
     * số dư vàng/KC, cấp thợ, tổng số thợ, số bạn bè, tuổi tài khoản và số
     * lần đã bị reset — để chủ game nhận diện tài khoản bất thường và xử
     * lý ngay bằng POST /api/players/reset. */
    if (req.method === 'GET' && url.pathname === '/api/owner/top-players') {
      if (!isOwner(req)) return sendJson(res, 401, { error: 'Sai mã chủ game (header x-owner-key)' });
      if (rateLimited('owner:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const ranked = Object.values(data.players)
        .filter((p) => p && Number(p.totalEarned) > 0)
        .sort((a, b) => (b.totalEarned - a.totalEarned) || ((a.createdAt || 0) - (b.createdAt || 0)));
      const players = ranked.slice(0, 50).map((p, i) => {
        const extras = extrasOf(p.tasks) || {};
        const oe = (extras.ownedExtra && typeof extras.ownedExtra === 'object') ? extras.ownedExtra : {};
        const minersCount = Object.values(p.miners || {}).reduce((s, n) => s + (Number(n) || 0), 0)
          + (Number(oe.robot) || 0) + (Number(oe.mo_tu_dong) || 0);
        return {
          rank: i + 1,
          playerId: p.playerId,
          name: (typeof p.displayName === 'string' && p.displayName) || ('Thợ mỏ #' + String(p.referralCode || p.playerId || '????').slice(-4).toUpperCase()),
          level: playerLevelOf(p.totalEarned),
          totalEarned: Math.floor(p.totalEarned),
          totalTaps: Math.floor(p.totalTaps || 0),
          gold: Math.floor(p.gold || 0),
          gems: Math.floor(p.gems || 0),
          minerLevel: p.minerLevel || 1,
          minersCount,
          friendsCount: friendsCountOf(p.playerId),
          referredBy: p.referredBy || null,
          createdAt: p.createdAt || null,
          lastSeen: p.lastSeen || null,
          resets: p.resets || 0,
        };
      });
      return sendJson(res, 200, { players, total: ranked.length });
    }

    /* ---- GET /api/leaderboard?playerId= ----
     * Bảng xếp hạng theo TỔNG VÀNG ĐÀO (totalEarned — con số server đã gác
     * bằng cơ chế chống gian lận ở POST /api/save). Trả Top 50 + hạng của
     * chính người hỏi. Chỉ lộ tên hiển thị + cấp + tổng vàng: KHÔNG trả
     * playerId, username hay ID Telegram của bất kỳ ai. */
    if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
      const pid = url.searchParams.get('playerId') || '';
      if (pid && !requestAuthorizedFor(req, pid)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('lb:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      const ranked = Object.values(data.players)
        .filter((p) => p && Number(p.totalEarned) > 0)
        .sort((a, b) => (b.totalEarned - a.totalEarned) || ((a.createdAt || 0) - (b.createdAt || 0)));
      const pub = (p, rank) => ({
        rank,
        name: (typeof p.displayName === 'string' && p.displayName) || ('Thợ mỏ #' + String(p.referralCode || p.playerId || '????').slice(-4).toUpperCase()),
        level: playerLevelOf(p.totalEarned),
        totalEarned: Math.floor(p.totalEarned),
        ...publicShowcaseOf(p),
        me: !!pid && p.playerId === pid,
      });
      const top = ranked.slice(0, 50).map((p, i) => pub(p, i + 1));
      let own = null;
      if (pid) {
        const idx = ranked.findIndex((p) => p.playerId === pid);
        if (idx >= 0) own = pub(ranked[idx], idx + 1);
      }
      return sendJson(res, 200, { top, own, total: ranked.length });
    }

    /* ---- GET /api/ref-leaderboard?playerId= ----
     * Bảng xếp hạng GIỚI THIỆU BẠN: xếp theo số BẠN CHĂM (người được mời đã
     * đào >= REFERRAL_MILESTONE_EARNED — cùng tiêu chí mốc thưởng ref), hòa
     * thì so tổng số bạn đã mời, rồi tài khoản tạo sớm hơn. Chỉ người đã mời
     * >= 1 bạn mới được xếp hạng. Trả Top 50 + hạng của chính người hỏi
     * (rank = null nếu chưa mời ai). Chỉ lộ tên + cấp + số bạn như bảng vàng. */
    if (req.method === 'GET' && url.pathname === '/api/ref-leaderboard') {
      const pid = url.searchParams.get('playerId') || '';
      if (pid && !requestAuthorizedFor(req, pid)) {
        return sendJson(res, 401, { error: 'Không xác thực được người chơi Telegram — hãy mở lại game trong Telegram' });
      }
      if (rateLimited('lb:' + clientIp(req), 60, 60000)) {
        return sendJson(res, 429, { error: 'Thao tác quá nhanh, thử lại sau ít giây' });
      }
      // Đếm 1 lượt duyệt: mỗi người mời -> {total, active}
      const counts = new Map();
      for (const p of Object.values(data.players)) {
        if (!p || !p.referredBy) continue;
        const c = counts.get(p.referredBy) || { total: 0, active: 0 };
        c.total++;
        if ((p.totalEarned || 0) >= REFERRAL_MILESTONE_EARNED) c.active++;
        counts.set(p.referredBy, c);
      }
      const ranked = Object.values(data.players)
        .filter((p) => p && counts.has(p.playerId))
        .sort((a, b) => {
          const ca = counts.get(a.playerId), cb = counts.get(b.playerId);
          return (cb.active - ca.active) || (cb.total - ca.total) || ((a.createdAt || 0) - (b.createdAt || 0));
        });
      const pub = (p, rank) => {
        const c = counts.get(p.playerId) || { total: 0, active: 0 };
        return {
          rank,
          name: (typeof p.displayName === 'string' && p.displayName) || ('Thợ mỏ #' + String(p.referralCode || p.playerId || '????').slice(-4).toUpperCase()),
          level: playerLevelOf(p.totalEarned),
          active: c.active,
          total: c.total,
          ...publicShowcaseOf(p),
          me: !!pid && p.playerId === pid,
        };
      };
      const top = ranked.slice(0, 50).map((p, i) => pub(p, i + 1));
      let own = null;
      if (pid && data.players[pid]) {
        const idx = ranked.findIndex((p) => p.playerId === pid);
        own = pub(data.players[pid], idx >= 0 ? idx + 1 : null);
      }
      return sendJson(res, 200, { top, own, total: ranked.length });
    }

    /* ---- POST /api/telegram-webhook (Bot Telegram: chào khi /start) ---- */
    if (req.method === 'POST' && url.pathname === '/api/telegram-webhook') {
      if (!BOT_TOKEN) return sendJson(res, 404, { error: 'Bot chưa được bật' });
      if (req.headers['x-telegram-bot-api-secret-token'] !== WEBHOOK_SECRET) {
        return sendJson(res, 401, { error: 'Sai secret webhook' });
      }
      const update = await readBody(req);
      const msg = update && update.message;
      if (msg && msg.chat && msg.chat.type === 'private' && typeof msg.text === 'string' && msg.text.startsWith('/start')) {
        const payload = msg.text.slice('/start'.length).trim().split(/\s+/)[0] || '';
        try { await sendWelcome(msg.chat.id, payload, msg.from); } catch (e) { console.error('Telegram sendMessage lỗi:', e.message); }
      }
      return sendJson(res, 200, { ok: true });
    }

    /* ---- File tĩnh ---- */
    if (req.method === 'GET') {
      let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
      filePath = path.normalize(path.join(PUBLIC_DIR, filePath));
      if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
      // Không phục vụ file nhạy cảm (mã nguồn server, dữ liệu, cấu hình, thư
      // mục ẩn) kể cả khi PUBLIC_DIR lùi về thư mục gốc của repo (vá 2026-11-24).
      const baseName = path.basename(filePath);
      if (baseName === 'server.js' || baseName === 'data.json' || baseName.startsWith('package') || baseName.startsWith('.') || filePath.includes(path.sep + '.')) {
        res.writeHead(404); return res.end('Not found');
      }
      fs.stat(filePath, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
        // Chống cache cũ: trình duyệt luôn hỏi lại server (ETag) — file chưa đổi
        // thì trả 304 (rất nhẹ), file đã đổi (deploy mới) thì nhận ngay bản mới.
        const etag = 'W/"' + st.size + '-' + Math.floor(st.mtimeMs) + '"';
        if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
        fs.readFile(filePath, (err2, buf) => {
          if (err2) { res.writeHead(404); return res.end('Not found'); }
          const ext = path.extname(filePath).toLowerCase();
          const type = MIME[ext] || 'application/octet-stream';
          // Tiết kiệm băng thông (vá 2026-11-27 sau sự cố hết 5GB free của
          // Render): asset có HASH trong tên file (ảnh webp, font) không bao
          // giờ đổi nội dung ở cùng một tên -> cache 1 năm immutable, trình
          // duyệt/webview không tải lại nữa. File không hash (index.html,
          // main.js, main.css) giữ no-cache + ETag để deploy mới có hiệu lực
          // ngay. File text được gzip (main.js ~1MB -> ~280KB).
          const hashedAsset = /-[a-z0-9]{6,}$/i.test(baseName.slice(0, baseName.length - ext.length))
            && ['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.woff', '.woff2'].includes(ext);
          // JS/CSS có mã phiên bản ?v=<hash nội dung> trong URL (build.mjs gắn
          // vào index.html) cũng bất biến như asset có hash: nội dung đổi thì
          // URL đổi. Cache 1 năm immutable để mở lại game không tốn lượt hỏi
          // kiểm tra qua funnel (~1,2s/lượt). Thiếu ?v= thì giữ no-cache.
          const versioned = (ext === '.js' || ext === '.css') && !!url.searchParams.get('v');
          const headers = {
            'Content-Type': type,
            'Cache-Control': (hashedAsset || versioned) ? 'public, max-age=31536000, immutable' : 'no-cache',
            'ETag': etag,
          };
          let body = buf;
          const compressible = type.startsWith('text/') || type === 'application/javascript' || type === 'application/json' || type === 'image/svg+xml';
          if (compressible && buf.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
            body = zlib.gzipSync(buf, { level: 6 });
            headers['Content-Encoding'] = 'gzip';
            headers['Vary'] = 'Accept-Encoding';
          }
          res.writeHead(200, headers);
          res.end(body);
        });
      });
      return;
    }

    return sendJson(res, 404, { error: 'Không tìm thấy' });
  } catch (e) {
    return sendJson(res, 500, { error: 'Lỗi server: ' + e.message });
  }
});

initStorage()
  .then(async () => {
    // Bot người chơi giả: gieo 10 tài khoản lúc boot (nếu chưa có) + tick nuôi.
    if (seedBots(Date.now())) await persistNow();
    setInterval(() => { try { botTick(Date.now()); } catch (e) { console.error('bot tick failed:', e && e.message ? e.message : e); } }, BOT_TICK_MS);
    server.listen(PORT, () => {
      console.log('Thợ Mỏ Vàng đang chạy tại http://localhost:' + PORT);
      registerTelegramWebhook();
    });
  })
  .catch((e) => {
    // Không in DATABASE_URL/mật khẩu ra log — chỉ in thông điệp lỗi
    console.error('Không khởi tạo được bộ lưu trữ, server không khởi động:', e.message);
    process.exit(1);
  });
