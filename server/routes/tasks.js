const express = require('express');
const router = express.Router();
const Task = require('../models/Task');
const { auth, adminOnly } = require('../middleware/auth');

const CATEGORY_VISUALS = {
  maps: { icon: 'fa-solid fa-location-dot', iconClass: 'maps' },
  youtube: { icon: 'fa-brands fa-youtube', iconClass: 'youtube' },
  tiktok: { icon: 'fa-brands fa-tiktok', iconClass: 'tiktok' },
  threads: { icon: 'fa-brands fa-threads', iconClass: 'threads' },
  bank: { icon: 'fa-solid fa-building-columns', iconClass: 'bank' },
  zalo: { icon: 'fa-solid fa-comments', iconClass: 'zalo' },
  facebook: { icon: 'fa-brands fa-facebook-f', iconClass: 'facebook' },
  custom: { icon: 'fa-solid fa-clipboard-list', iconClass: 'custom' }
};

function safeString(value) {
  return String(value || '').trim();
}
function isSafeUrl(value) {
  if (!value) return '';
  try {
    const parsed = new URL(String(value).trim());
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : '';
  } catch (_) {
    return '';
  }
}
function isSafeImageSource(value) {
  if (!value) return '';
  const v = String(value).trim();
  if (/^data:image\/(png|jpe?g|webp);base64,/i.test(v)) return v;
  return isSafeUrl(v);
}
function normalizeInstructions(instructions) {
  if (!Array.isArray(instructions)) return [];
  return instructions.map(step => {
    const rawLinks = Array.isArray(step && step.links) ? step.links : [];
    const rawImages = Array.isArray(step && step.images) ? step.images : [];
    const rawSamples = Array.isArray(step && step.samples) ? step.samples : [];
    const links = rawLinks.map(item => ({
      url: isSafeUrl(item && (item.url || item.linkUrl)),
      label: safeString(item && (item.label || item.linkLabel))
    })).filter(item => item.url || item.label);
    const images = rawImages.map(item => ({
      url: isSafeImageSource(item && (item.url || item.imageUrl)),
      alt: safeString(item && (item.alt || item.imageAlt))
    })).filter(item => item.url || item.alt);
    const samples = rawSamples.map(item => ({
      title: safeString(item && (item.title || item.label)),
      text: safeString(item && (item.text || item.content))
    })).filter(item => item.title || item.text);
    const linkUrl = isSafeUrl(step && (step.linkUrl || step.url));
    const imageUrl = isSafeImageSource(step && (step.imageUrl || step.image));
    if (linkUrl && !links.some(item => item.url === linkUrl)) links.unshift({ url: linkUrl, label: safeString(step && step.linkLabel) });
    if (imageUrl && !images.some(item => item.url === imageUrl)) images.unshift({ url: imageUrl, alt: safeString(step && step.imageAlt) });
    return {
      title: safeString(step && (step.title || step.stepTitle || step.heading)),
      text: safeString(step && step.text),
      tagTitle: safeString(step && (step.tagTitle || step.tagLabel || step.badgeTitle)),
      tagText: safeString(step && (step.tagText || step.tag || step.badgeText || step.importantText)),
      linkUrl: links[0] ? links[0].url : '',
      linkLabel: links[0] ? links[0].label : '',
      imageUrl: images[0] ? images[0].url : '',
      imageAlt: images[0] ? images[0].alt : '',
      links,
      images,
      samples
    };
  }).filter(step => step.title || step.text || step.tagTitle || step.tagText || step.links.length || step.images.length || step.samples.length);
}
function normalizeTaskPayload(input) {
  const data = Object.assign({}, input || {});
  data.category = String(data.category || 'custom').toLowerCase().trim();
  const visual = CATEGORY_VISUALS[data.category] || CATEGORY_VISUALS.custom;
  data.icon = visual.icon;
  data.iconClass = visual.iconClass;
  data.instructionWarning = safeString(data.instructionWarning || data.warningText || data.ageWarning);
  data.instructions = normalizeInstructions(data.instructions);
  return data;
}

// Public/user task list: only show active tasks so users cannot submit deleted or paused tasks.
router.get('/', async (req,res)=>{
  try {
    const tasks = await Task.find({ isActive: { $ne: false } }).sort({ sortOrder: 1, createdAt: 1 });
    res.json(tasks);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Không thể tải danh sách nhiệm vụ từ database.' });
  }
});

router.get('/admin/all', auth, adminOnly, async (req, res) => {
  try {
    const tasks = await Task.find({}).sort({ isActive: -1, sortOrder: 1, createdAt: 1 });
    res.json(tasks);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'KhÃ´ng thá»ƒ táº£i danh sÃ¡ch nhiá»‡m vá»¥.' });
  }
});

// admin create
router.post('/', auth, adminOnly, async (req,res)=>{
  try{
    const data = normalizeTaskPayload(req.body);
    const t = new Task(data);
    await t.save();
    res.json(t);
  }catch(err){ console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.put('/:id', auth, adminOnly, async (req,res)=>{
  try{
    const id = req.params.id;
    const updated = await Task.findOneAndUpdate({ id }, normalizeTaskPayload(req.body), { new: true, upsert:false });
    if (!updated) return res.status(404).json({ error: 'Not found' });
    res.json(updated);
  }catch(err){ console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.patch('/:id/active', auth, adminOnly, async (req, res) => {
  try {
    const id = req.params.id;
    const isActive = Boolean(req.body && req.body.isActive);
    const task = await Task.findOneAndUpdate({ id }, { $set: { isActive } }, { new: true });
    if (!task) return res.status(404).json({ error: 'Not found' });
    res.json({
      ok: true,
      task,
      message: isActive ? 'Nhiá»‡m vá»¥ Ä‘Ã£ Ä‘Æ°á»£c má»Ÿ láº¡i.' : 'Nhiá»‡m vá»¥ Ä‘Ã£ Ä‘Æ°á»£c táº¡m dá»«ng.'
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id', auth, adminOnly, async (req,res)=>{
  try{
    const id = req.params.id;
    const task = await Task.findOneAndUpdate({ id }, { $set: { isActive: false } }, { new: true });
    if (!task) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, task, message: 'Nhiệm vụ đã được tạm dừng để giữ lịch sử đơn đã nộp.' });
  }catch(err){ console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.get('/:id', async (req, res) => {
  try {
    const task = await Task.findOne({ id: req.params.id });
    if (!task) return res.status(404).json({ error: 'Not found' });
    res.json(task);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
