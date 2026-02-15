const fs = require('fs');
const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} = require('discord.js');

/* ======================
   CONFIG
   ====================== */

const LIVE_FEED_CHANNEL_ID = '1472033465628102717';
const ON_DUTY_ROLE_ID = '1472478359501144197';
const MONTHLY_LOG_CHANNEL_ID = '1472593618584866886';
const ADMIN_ROLE_ID = '1472595468172394558';
const DATA_FILE = './dutyData.json';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

/* ======================
   STORAGE
   ====================== */

const onDuty = new Map();   // userId -> punch in timestamp
let totalTime = {};        // userId -> minutes worked
let lastResetMonth = null;
let dutyMessage = null;

/* ======================
   SAVE / LOAD
   ====================== */

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify({
    onDuty: Object.fromEntries(onDuty),
    totalTime,
    lastResetMonth
  }, null, 2));
}

function loadData() {
  if (!fs.existsSync(DATA_FILE)) return;
  const data = JSON.parse(fs.readFileSync(DATA_FILE));

  if (data.onDuty) {
    for (const [id, ts] of Object.entries(data.onDuty)) {
      onDuty.set(id, ts);
    }
  }
  if (data.totalTime) totalTime = data.totalTime;
  if (data.lastResetMonth) lastResetMonth = data.lastResetMonth;
}

/* ======================
   MONTHLY RESET
   ====================== */

function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}`;
}

async function runMonthlyReset(guild) {
  const logChannel = await guild.channels.fetch(MONTHLY_LOG_CHANNEL_ID);
  if (!logChannel) return;

  const sorted = Object.entries(totalTime)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  let desc = 'No duty data recorded.';
  if (sorted.length) {
    desc = '';
    let i = 1;
    for (const [id, mins] of sorted) {
      desc += `${i}. <@${id}> — **${Math.floor(mins / 60)}h ${mins % 60}m**\n`;
      i++;
    }
  }

  await logChannel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle('🏆 Monthly Duty Leaderboard')
        .setColor(0x00AE86)
        .setDescription(desc)
        .setFooter({ text: 'Monthly totals have been reset' })
    ]
  });

  totalTime = {};
  lastResetMonth = currentMonthKey();
  saveData();
}

/* ======================
   BOT STARTUP
   ====================== */

client.once('ready', async () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  loadData();

  const guild = client.guilds.cache.first();
  if (lastResetMonth !== currentMonthKey()) {
    await runMonthlyReset(guild);
  }

  const channel = await client.channels.fetch(LIVE_FEED_CHANNEL_ID);
  if (!channel) return;

  // Reapply On Duty roles
  for (const userId of onDuty.keys()) {
    try {
      const member = await guild.members.fetch(userId);
      await member.roles.add(ON_DUTY_ROLE_ID);
    } catch {}
  }

  // Clear old feed messages
  const messages = await channel.messages.fetch({ limit: 10 });
  await channel.bulkDelete(messages, true);

  const embed = new EmbedBuilder()
    .setTitle('Live Duty Feed')
    .setColor(0x2f3136)
    .setDescription('No officers currently punched in.')
    .setFooter({ text: 'Corrections | Live Feed' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('clock_on').setLabel('Punch In').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('clock_off').setLabel('Punch Off').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('leaderboard').setLabel('Leaderboard').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('restart_bot').setLabel('Restart Bot').setStyle(ButtonStyle.Danger)
  );

  dutyMessage = await channel.send({ embeds: [embed], components: [row] });
  updateDutyEmbed();
});

/* ======================
   UPDATE FEED
   ====================== */

function updateDutyEmbed() {
  if (!dutyMessage) return;

  let desc = 'No officers currently punched in.';
  if (onDuty.size) {
    desc = `**Officers Punched In: ${onDuty.size}**\n\n`;
    for (const id of onDuty.keys()) desc += `• <@${id}>\n`;
  }

  dutyMessage.edit({
    embeds: [
      new EmbedBuilder()
        .setTitle('Live Duty Feed')
        .setColor(0x2f3136)
        .setDescription(desc)
        .setFooter({ text: 'Corrections | Live Feed' })
    ]
  });
}

/* ======================
   BUTTON HANDLING
   ====================== */

client.on('interactionCreate', async interaction => {
  if (!interaction.isButton()) return;

  const userId = interaction.user.id;
  const member = await interaction.guild.members.fetch(userId);

  if (interaction.customId === 'clock_on') {
    if (onDuty.has(userId)) {
      return interaction.reply({ content: '❌ Already punched in.', ephemeral: true });
    }

    onDuty.set(userId, Date.now());
    await member.roles.add(ON_DUTY_ROLE_ID);
    saveData();
    updateDutyEmbed();

    return interaction.reply({ content: '🟢 Punched in.', ephemeral: true });
  }

  if (interaction.customId === 'clock_off') {
    if (!onDuty.has(userId)) {
      return interaction.reply({ content: '❌ Not punched in.', ephemeral: true });
    }

    const mins = Math.floor((Date.now() - onDuty.get(userId)) / 60000);
    onDuty.delete(userId);
    totalTime[userId] = (totalTime[userId] || 0) + mins;

    await member.roles.remove(ON_DUTY_ROLE_ID);
    saveData();
    updateDutyEmbed();

    return interaction.reply({
      content: `🔴 Punched off — **${mins} minutes** logged.`,
      ephemeral: true
    });
  }

  if (interaction.customId === 'leaderboard') {
    const sorted = Object.entries(totalTime).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!sorted.length) {
      return interaction.reply({ content: 'No data yet.', ephemeral: true });
    }

    let text = '';
    let i = 1;
    for (const [id, mins] of sorted) {
      text += `${i}. <@${id}> — **${Math.floor(mins / 60)}h ${mins % 60}m**\n`;
      i++;
    }

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('🏆 Duty Leaderboard')
          .setColor(0xFFD700)
          .setDescription(text)
      ],
      ephemeral: true
    });
  }

  if (interaction.customId === 'restart_bot') {
    if (!member.roles.cache.has(ADMIN_ROLE_ID)) {
      return interaction.reply({ content: '❌ You do not have permission.', ephemeral: true });
    }

    await interaction.reply({ content: '♻️ Restarting bot...', ephemeral: true });
    setTimeout(() => process.exit(0), 1500);
  }
});

/* ======================
   LOGIN
   ====================== */

client.login(process.env.BOT_TOKEN);

