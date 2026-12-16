"""
PANAME - procedural 3D asset builder (Blender 5.x, headless, no external files).

    blender -b --factory-startup -P blender/build_assets.py -- public/models

Optional flags after the output dir:
    --only car_hatch,eiffel   build a subset
    --extra DIR               also render extra check views (side / rear / top) into DIR
    --no-preview              skip the preview renders
    --engine cycles|eevee     preview renderer (default cycles on CPU: no GPU needed, robust headless)

Conventions: meters, Blender Z up (exported glTF +Y up), vehicles face Blender -Y
(glTF +Z), origin on the ground. Left = -X, Right = +X.
"""
import bpy
import bmesh
import math
import os
import sys
import time
import bisect
from math import sin, cos, pi, radians, sqrt, exp
from mathutils import Vector, Matrix, noise
from mathutils.bvhtree import BVHTree

# ----------------------------------------------------------------------------- args
ARGV = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def _flag(name, default=None):
    if name in ARGV:
        i = ARGV.index(name)
        if i + 1 < len(ARGV):
            return ARGV[i + 1]
    return default


_pos = []
_skip = False
for _a in ARGV:
    if _skip:
        _skip = False
        continue
    if _a in ('--only', '--extra', '--engine'):
        _skip = True
        continue
    if _a.startswith('--'):
        continue
    _pos.append(_a)

OUT_DIR = os.path.abspath(_pos[0] if _pos else 'public/models')
try:
    SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
except NameError:
    SCRIPT_DIR = os.path.join(os.getcwd(), 'blender')
PREVIEW_DIR = os.path.join(SCRIPT_DIR, 'previews')
ONLY = [s for s in (_flag('--only') or '').split(',') if s]
EXTRA_DIR = _flag('--extra')
NO_PREVIEW = '--no-preview' in ARGV
ENGINE = (_flag('--engine') or 'cycles').lower()


# ----------------------------------------------------------------------------- materials
def srgb(r, g, b):
    f = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (f(r), f(g), f(b))


MAT_SPEC = {
    'Paint': dict(color=(0.45, 0.015, 0.02), metallic=0.4, roughness=0.25),
    'Glass': dict(color=(0.012, 0.016, 0.02), metallic=0.25, roughness=0.05),
    'Chrome': dict(color=(0.86, 0.86, 0.88), metallic=1.0, roughness=0.12),
    'Rubber': dict(color=(0.022, 0.022, 0.024), metallic=0.0, roughness=0.9),
    'Plastic': dict(color=(0.03, 0.03, 0.033), metallic=0.0, roughness=0.55),
    'Interior': dict(color=(0.012, 0.012, 0.014), metallic=0.0, roughness=0.85),
    'Headlight': dict(color=(0.85, 0.88, 0.92), metallic=0.5, roughness=0.1,
                      emission=(1.0, 0.97, 0.9), strength=0.0),
    'Taillight': dict(color=(0.5, 0.012, 0.012), metallic=0.1, roughness=0.18,
                      emission=(1.0, 0.04, 0.02), strength=0.0),
    'SirenBlue': dict(color=(0.02, 0.09, 0.85), metallic=0.1, roughness=0.18,
                      emission=(0.1, 0.3, 1.0), strength=0.0),
    'TaxiSign': dict(color=(0.92, 0.9, 0.82), metallic=0.0, roughness=0.35,
                     emission=(1.0, 0.95, 0.8), strength=0.0),
    'Livery': dict(color=(0.008, 0.03, 0.2), metallic=0.3, roughness=0.3),
    'LiveryWhite': dict(color=(0.88, 0.88, 0.88), metallic=0.2, roughness=0.3),
    'EiffelMetal': dict(color=srgb(0x6a / 255, 0x4c / 255, 0x37 / 255), metallic=0.6, roughness=0.55),
    'Stone': dict(color=srgb(0.84, 0.78, 0.66), metallic=0.0, roughness=0.85),
}
MATS = {}
MAT_OVERRIDE = {}


def MAT(name):
    m = MATS.get(name)
    if m is not None:
        return m
    spec = dict(MAT_SPEC[name])
    spec.update(MAT_OVERRIDE.get(name, {}))
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
        nt.links.new(bsdf.outputs[0], out.inputs[0])
    col = spec['color']
    bsdf.inputs['Base Color'].default_value = (col[0], col[1], col[2], 1.0)
    bsdf.inputs['Metallic'].default_value = spec.get('metallic', 0.0)
    bsdf.inputs['Roughness'].default_value = spec.get('roughness', 0.5)
    if 'emission' in spec:
        e = spec['emission']
        bsdf.inputs['Emission Color'].default_value = (e[0], e[1], e[2], 1.0)
        bsdf.inputs['Emission Strength'].default_value = spec.get('strength', 0.0)
    m.diffuse_color = (col[0], col[1], col[2], 1.0)
    m.metallic = spec.get('metallic', 0.0)
    m.roughness = spec.get('roughness', 0.5)
    MATS[name] = m
    return m


# ----------------------------------------------------------------------------- scene / mesh utils
_FIRST_RESET = [True]


def reset_scene():
    # read_factory_settings only once: re-reading it between EEVEE renders crashes Blender 5.3 (stale world probe)
    if _FIRST_RESET[0]:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        _FIRST_RESET[0] = False
    else:
        for ob in list(bpy.data.objects):
            bpy.data.objects.remove(ob, do_unlink=True)
        for coll in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
            for d in list(coll):
                coll.remove(d)
    MATS.clear()


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


class MB:
    """Tiny mesh builder: vertices, faces, per-face material names and smooth flags."""

    def __init__(self):
        self.v, self.f, self.fm, self.sm, self.mats = [], [], [], [], []

    def mi(self, name):
        if name not in self.mats:
            self.mats.append(name)
        return self.mats.index(name)

    def add_v(self, p):
        self.v.append((float(p[0]), float(p[1]), float(p[2])))
        return len(self.v) - 1

    def add_f(self, idx, mat, smooth=True):
        self.f.append(tuple(idx))
        self.fm.append(self.mi(mat))
        self.sm.append(bool(smooth))

    def obj(self, name, recalc=True):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        for m in self.mats:
            me.materials.append(MAT(m))
        if self.f:
            me.polygons.foreach_set('material_index', self.fm)
            me.polygons.foreach_set('use_smooth', self.sm)
        me.validate()
        me.update()
        ob = link(bpy.data.objects.new(name, me))
        if recalc:
            recalc_normals(ob)
        return ob


def recalc_normals(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def flip_normals(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def bm_obj(name, bm, mats, smooth=False):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(MAT(m))
    for p in me.polygons:
        p.use_smooth = smooth
    me.update()
    return link(bpy.data.objects.new(name, me))


def apply_mods(ob):
    if not ob.modifiers:
        return ob
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = ob.name
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def smooth_angle(ob, deg=35.0):
    me = ob.data
    for p in me.polygons:
        p.use_smooth = True
    try:
        me.set_sharp_from_angle(angle=radians(deg))
    except Exception:
        bpy.ops.object.select_all(action='DESELECT')
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.shade_smooth_by_angle(angle=radians(deg))
    me.update()


def flat(ob):
    for p in ob.data.polygons:
        p.use_smooth = False


def join(objs, name):
    objs = [o for o in objs if o is not None]
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def delete(ob):
    me = ob.data if ob.type == 'MESH' else None
    bpy.data.objects.remove(ob, do_unlink=True)
    if me is not None and me.users == 0:
        bpy.data.meshes.remove(me)


def set_origin(ob, p):
    """Move the object origin to world point p without moving geometry (object must be at identity)."""
    p = Vector(p)
    ob.data.transform(Matrix.Translation(-p))
    ob.location = p


def empty(name, loc, size=0.2):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = 'PLAIN_AXES'
    e.empty_display_size = size
    e.location = Vector(loc)
    return link(e)


def add_mod(ob, kind, **kw):
    md = ob.modifiers.new(kind.lower(), kind)
    for k, v in kw.items():
        setattr(md, k, v)
    return md


def box(name, c, s, mat, bevel=0.0, seg=2, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(s), verts=bm.verts)
    if rot is not None:
        bmesh.ops.transform(bm, matrix=rot.to_matrix().to_4x4() if hasattr(rot, 'to_matrix') else rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector(c), verts=bm.verts)
    ob = bm_obj(name, bm, [mat])
    if bevel > 0:
        add_mod(ob, 'BEVEL', width=bevel, segments=seg, limit_method='ANGLE')
        apply_mods(ob)
    return ob


def box_minmax(name, lo, hi, mat, bevel=0.0, seg=1):
    lo, hi = Vector(lo), Vector(hi)
    return box(name, (lo + hi) / 2, hi - lo, mat, bevel, seg)


def cyl(name, p0, p1, r, seg, mat, r1=None, cap=True, smooth=True):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=seg, radius1=r,
                          radius2=r if r1 is None else r1, depth=d.length)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bmesh.ops.transform(bm, matrix=Matrix.Translation((p0 + p1) / 2) @ q.to_matrix().to_4x4(), verts=bm.verts)
    ob = bm_obj(name, bm, [mat], smooth)
    if smooth:
        smooth_angle(ob, 40)
    return ob


def sphere(name, c, r, mat, us=16, vs=10, scale=(1, 1, 1)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=us, v_segments=vs, radius=r)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector(c), verts=bm.verts)
    return bm_obj(name, bm, [mat], True)


def tube_path(name, pts, r, seg, mat, cap=True):
    """Round tube along a polyline (parallel-transported rings)."""
    pts = [Vector(p) for p in pts]
    mb = MB()
    rings = []
    prev_n = None
    for i, p in enumerate(pts):
        if i == 0:
            tdir = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            tdir = (pts[-1] - pts[-2]).normalized()
        else:
            tdir = ((pts[i + 1] - pts[i]).normalized() + (pts[i] - pts[i - 1]).normalized()).normalized()
        if prev_n is None:
            ref = Vector((0, 0, 1)) if abs(tdir.z) < 0.9 else Vector((1, 0, 0))
            n = tdir.cross(ref).normalized()
        else:
            n = (prev_n - tdir * prev_n.dot(tdir)).normalized()
        prev_n = n
        b = tdir.cross(n)
        rings.append([mb.add_v(p + (n * cos(2 * pi * k / seg) + b * sin(2 * pi * k / seg)) * r) for k in range(seg)])
    for a, bb in zip(rings[:-1], rings[1:]):
        for k in range(seg):
            k2 = (k + 1) % seg
            mb.add_f((a[k], a[k2], bb[k2], bb[k]), mat)
    if cap:
        mb.add_f(rings[0][::-1], mat, False)
        mb.add_f(rings[-1], mat, False)
    ob = mb.obj(name)
    smooth_angle(ob, 50)
    return ob


def lathe(mb, prof, seg, mat, loop=False, smooth=True, phase=0.0):
    """Revolve a (x, radius) profile around the X axis."""
    rings = []
    for x, r in prof:
        rings.append([mb.add_v((x, r * cos(2 * pi * i / seg + phase), r * sin(2 * pi * i / seg + phase)))
                      for i in range(seg)])
    pairs = list(zip(rings[:-1], rings[1:]))
    if loop:
        pairs.append((rings[-1], rings[0]))
    for a, b in pairs:
        for i in range(seg):
            i2 = (i + 1) % seg
            mb.add_f((a[i], a[i2], b[i2], b[i]), mat, smooth)
    return rings


def pchip(pts):
    """Monotone cubic interpolation through (x, y) control points (clamped outside)."""
    xs = [float(p[0]) for p in pts]
    ys = [float(p[1]) for p in pts]
    n = len(xs)
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])

    def f(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        i = bisect.bisect_right(xs, x) - 1
        t = (x - xs[i]) / h[i]
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] +
                (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])
    return f


def chaikin(pts, it=2):
    for _ in range(it):
        new = []
        n = len(pts)
        for i in range(n):
            p, q = pts[i], pts[(i + 1) % n]
            new.append((0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]))
            new.append((0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]))
        pts = new
    return pts


def rrect(w, h, r, seg=4, cx=0.0, cy=0.0):
    r = min(r, w / 2 - 1e-4, h / 2 - 1e-4)
    pts = []
    for ox, oy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90),
                       (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(seg + 1):
            a = radians(a0 + 90.0 * i / seg)
            pts.append((cx + ox + r * cos(a), cy + oy + r * sin(a)))
    return pts


def ellipse(rx, ry, n=20, cx=0.0, cy=0.0):
    return [(cx + rx * cos(2 * pi * i / n), cy + ry * sin(2 * pi * i / n)) for i in range(n)]


# ----------------------------------------------------------------------------- projection decals
class Surf:
    """BVH of a mesh object + per-face material names, used to project decals onto it."""

    def __init__(self, ob):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bm.transform(ob.matrix_world)
        bm.faces.ensure_lookup_table()
        names = [m.name if m else '' for m in ob.data.materials]
        self.fmat = [names[f.material_index] if f.material_index < len(names) else '' for f in bm.faces]
        self.bvh = BVHTree.FromBMesh(bm)
        bm.free()

    def hit(self, origin, d, dist=20.0):
        return self.bvh.ray_cast(Vector(origin), Vector(d).normalized(), dist)


def frame(dirv, up=(0, 0, 1)):
    d = Vector(dirv).normalized()
    upv = Vector(up)
    if abs(d.dot(upv)) > 0.99:
        upv = Vector((0, 1, 0))
    u = d.cross(upv).normalized()
    v = u.cross(d).normalized()
    return d, u, v


def project_mesh(name, v2, faces, surf, center, dirv, mat, offset=0.004, thick=0.004,
                 accept=('Paint',), up=(0, 0, 1), back=4.0, subdiv=0):
    d, u, v = frame(dirv, up)
    C = Vector(center)
    pos = []
    for a, b in v2:
        o = C + u * a + v * b - d * back
        loc, nrm, idx, dist = surf.bvh.ray_cast(o, d, back * 3)
        if loc is None or (accept and surf.fmat[idx] not in accept):
            pos.append(None)
            continue
        if nrm.dot(d) > 0:
            nrm = -nrm
        pos.append(loc + nrm * offset)
    mb = MB()
    remap = {}
    for f in faces:
        if any(pos[i] is None for i in f):
            continue
        idx = []
        for i in f:
            if i not in remap:
                remap[i] = mb.add_v(pos[i])
            idx.append(remap[i])
        mb.add_f(idx, mat, True)
    if not mb.f:
        print('  ! decal %s missed the surface' % name)
        return None
    ob = mb.obj(name, recalc=False)
    if subdiv:  # densify, then snap back onto the surface (long strokes on tight curvature)
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=subdiv, use_grid_fill=True)
        for vv in bm.verts:
            loc, nrm, idx, dist = surf.bvh.ray_cast(vv.co - d * back, d, back * 3)
            if loc is not None:
                vv.co = loc + (nrm if nrm.dot(d) < 0 else -nrm) * offset
        bm.to_mesh(ob.data)
        bm.free()
        ob.data.update()
    nsum = Vector()
    for p in ob.data.polygons:
        nsum += p.normal * p.area
    if nsum.dot(d) > 0:
        flip_normals(ob)
    if thick > 0:
        add_mod(ob, 'SOLIDIFY', thickness=thick, offset=-1.0, use_even_offset=True)
        apply_mods(ob)
    return ob


def decal_geom(outline, rings=3):
    n = len(outline)
    cx = sum(p[0] for p in outline) / n
    cy = sum(p[1] for p in outline) / n
    v2, faces = [], []
    for k in range(rings):
        s = 1.0 - k / rings
        v2 += [(cx + (a - cx) * s, cy + (b - cy) * s) for a, b in outline]
    v2.append((cx, cy))
    c = len(v2) - 1
    for k in range(rings - 1):
        for i in range(n):
            i2 = (i + 1) % n
            faces.append((k * n + i, k * n + i2, (k + 1) * n + i2, (k + 1) * n + i))
    last = (rings - 1) * n
    for i in range(n):
        faces.append((last + i, last + (i + 1) % n, c))
    return v2, faces


def grid_geom(a0, a1, nu, bfun, nv):
    """Rectangle-ish grid: a in [a0,a1], b in bfun(a) -> (b0, b1)."""
    v2, faces = [], []
    for i in range(nu + 1):
        a = a0 + (a1 - a0) * i / nu
        b0, b1 = bfun(a)
        for j in range(nv + 1):
            v2.append((a, b0 + (b1 - b0) * j / nv))
    for i in range(nu):
        for j in range(nv):
            k = i * (nv + 1) + j
            faces.append((k, k + nv + 1, k + nv + 2, k + 1))
    return v2, faces


def decal(name, surf, center, dirv, outline, mat, offset=0.004, thick=0.004, rings=3,
          accept=('Paint',), up=(0, 0, 1)):
    v2, faces = decal_geom(outline, rings)
    return project_mesh(name, v2, faces, surf, center, dirv, mat, offset, thick, accept, up)


def mirror_outline(outline):
    return [(-a, b) for a, b in outline][::-1]


def text_geom(body, size, bold=0.0, res=3):
    cu = bpy.data.curves.new('txt', type='FONT')
    cu.body = body
    cu.size = size
    cu.align_x = 'CENTER'
    cu.align_y = 'CENTER'
    cu.resolution_u = res
    try:
        cu.offset = bold
    except Exception:
        pass
    ob = link(bpy.data.objects.new('txt', cu))
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    v2 = [(v.co.x, v.co.y) for v in me.vertices]
    faces = [tuple(p.vertices) for p in me.polygons]
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.curves.remove(cu)
    bpy.data.meshes.remove(me)
    return v2, faces


def text_decal(name, surf, txt, size, center, dirv, mat, up=(0, 0, 1), offset=0.006, thick=0.002,
               accept=('Paint', 'Livery', 'LiveryWhite', 'TaxiSign'), bold=0.0, stretch=1.0, res=3, subdiv=0):
    v2, faces = text_geom(txt, size, bold, res)
    v2 = [(a * stretch, b) for a, b in v2]
    return project_mesh(name, v2, faces, surf, center, dirv, mat, offset, thick, accept, up, subdiv=subdiv)


# ============================================================================= CARS
class CarBody:
    NH = 16  # points in the half cross-section

    def __init__(self, P):
        self.P = P
        self.L = P['L']
        self.fa = P['fo']
        self.ra = P['fo'] + P['wb']
        self.tm = P['fo'] + P['wb'] / 2.0
        self.f_zt = pchip(P['ztop'])
        self.f_zb = pchip(P['zbot'])
        self.f_hw = pchip(P['hw'])
        self.f_belt = pchip(P['belt'])
        self.f_wr = pchip(P['wr'])

    def y(self, t):
        return t - self.tm

    def section(self, t, rounding=True):
        P = self.P
        zb, zt, w = self.f_zb(t), self.f_zt(t), self.f_hw(t)
        belt, wr = self.f_belt(t), self.f_wr(t)
        zs = min(belt, zt - 0.025)
        H = zt - zs
        hs = zs - zb
        rr = min(P['rr'], H * 0.4)
        crown = min(P['crown'], H * 0.3)
        xs = w - P['sh_in']
        xg0 = xs - P['step']
        wr = min(wr, xg0 - 0.012)
        rk = min(0.10, hs * 0.22)
        pts = [(0.0, zb), (w * 0.5, zb), (w - 0.10, zb + 0.004), (w - 0.032, zb + 0.03),
               (w - 0.006, zb + rk), (w, zb + 0.42 * hs), (w - 0.004, zb + 0.72 * hs),
               (w - 0.022, zs - min(0.045, hs * 0.1)), (xs, zs)]
        gz0 = zs + min(0.012, H * 0.2)
        gtop = zt - crown - rr
        bul = P.get('bulge', 0.012) * min(1.0, H / 0.3)
        pts += [(xg0, gz0), (0.5 * (xg0 + wr) + bul, 0.5 * (gz0 + gtop)), (wr, gtop),
                (wr - rr * 0.2929, gtop + rr * 0.7071), (wr - rr, zt - crown),
                ((wr - rr) * 0.5, zt - crown * 0.25), (0.0, zt)]
        if rounding:
            d = 0.0
            rf, rb = P['rf'], P['rb']
            if t < rf:
                d = rf - sqrt(max(0.0, rf * rf - (rf - t) ** 2))
            elif t > self.L - rb:
                e = self.L - t
                d = rb - sqrt(max(0.0, rb * rb - (rb - e) ** 2))
            if d > 1e-6:
                sx = max(0.05, (w - d) / w)
                ztop2, zbot2 = zt - 0.6 * d, zb + 0.25 * d
                pts = [(x * sx, zbot2 + (z - zb) * (ztop2 - zbot2) / (zt - zb)) for x, z in pts]
        return pts

    def stations(self):
        P, L = self.P, self.L
        fixed = set()
        nr = 6
        for k in range(nr + 1):
            th = (pi / 2) * k / nr
            fixed.add(P['rf'] * (1 - cos(th)))
            fixed.add(L - P['rb'] * (1 - cos(th)))
        for s in P['seams'] + P.get('seams_up', []) + P.get('top_seams', []):
            fixed.add(s - 0.004)
            fixed.add(s + 0.004)
        rngs = P['side_glass'] + P['bpillar'] + [P['windshield'], P['rear_glass']] + P.get('ws_frame', [])
        for a, b in rngs:
            fixed.add(a)
            fixed.add(b)
        fixed.update(P.get('extra_t', []))
        fixed = sorted(round(t, 5) for t in fixed if 0 <= t <= L)
        out = []
        for t in fixed:
            if not out or t - out[-1] > 0.003:
                out.append(t)
        n = int(round(L / P.get('dt', 0.08)))
        extra = []
        for i in range(n + 1):
            t = L * i / n
            if min(abs(t - f) for f in out) > 0.022:
                extra.append(t)
        return sorted(out + extra)

    def face_mat(self, band, t):
        P = self.P

        def inr(rngs):
            return any(a <= t <= b for a, b in rngs)

        def seam(lst):
            return any(abs(t - s) < 0.0045 for s in lst)
        if band <= 1:
            return 'Plastic'
        if band <= 3:
            return P.get('rocker_mat', 'Paint')
        if band <= 7:
            return 'Interior' if seam(P['seams']) else 'Paint'
        if band == 8:
            if inr(P['side_glass']):
                return P.get('belt_mat', 'Plastic')
            return 'Interior' if seam(P['seams']) else 'Paint'
        if band in (9, 10):
            if inr(P['side_glass']):
                return 'Glass'
            if inr(P['bpillar']):
                return 'Plastic'
            if seam(P.get('seams_up', [])) or seam(P.get('top_seams', [])):
                return 'Interior'
            return 'Paint'
        if band == 11:
            return 'Interior' if seam(P.get('top_seams', [])) else 'Paint'
        if inr(P.get('ws_frame', [])):
            return 'Plastic'
        if inr([P['windshield'], P['rear_glass']]):
            return 'Glass'
        if seam(P.get('top_seams', [])):
            return 'Interior'
        return 'Paint'

    def build(self):
        ts = self.stations()
        mb = MB()
        rings = []
        nh = self.NH
        for t in ts:
            half = self.section(t)
            y = self.y(t)
            ring = [(x, y, z) for x, z in half] + [(-x, y, z) for x, z in reversed(half[1:-1])]
            rings.append([mb.add_v(p) for p in ring])
        N = len(rings[0])
        for k in range(len(ts) - 1):
            tm = 0.5 * (ts[k] + ts[k + 1])
            for j in range(N):
                j2 = (j + 1) % N
                band = j if j < nh - 1 else 2 * (nh - 1) - 1 - j
                mb.add_f((rings[k][j], rings[k + 1][j], rings[k + 1][j2], rings[k][j2]),
                         self.face_mat(band, tm))
        mb.add_f(rings[0][::-1], self.P.get('front_cap', 'Paint'))
        mb.add_f(rings[-1], self.P.get('rear_cap', 'Paint'))
        return mb.obj('Body')

    # wheel placement
    def wheel_x(self, t):
        P = self.P
        return self.f_hw(t) - P['wheel_in'] - P['tw'] / 2.0


def build_wheel(name, P, side):
    """Tire (Rubber) + rim (Chrome) around X, centered on origin, outer face toward side*X."""
    r, tw, rim = P['r'], P['tw'], P['rim_r']
    seg = P.get('wseg', 24)
    mb = MB()
    h = tw / 2.0
    sw = r - rim
    g = 0.006
    tire = [(-h * 0.80, rim + 0.004), (-h * 0.98, rim + 0.40 * sw), (-h * 0.95, r - 0.25 * sw),
            (-h * 0.78, r - 0.004), (-h * 0.45, r), (h * 0.45, r), (h * 0.78, r - 0.004),
            (h * 0.95, r - 0.25 * sw), (h * 0.98, rim + 0.40 * sw), (h * 0.80, rim + 0.004), (0.0, rim - 0.004)]
    lathe(mb, tire, seg, 'Rubber', loop=True)
    rimp = [(h * 0.86, rim + 0.010), (h * 0.90, rim - 0.004), (h * 0.70, rim - 0.022),
            (-h * 0.70, rim - 0.022), (-h * 0.70, rim - 0.010), (h * 0.60, rim - 0.006)]
    lathe(mb, rimp, seg, 'Chrome', loop=True)
    # dark backing disc (visible between the spokes)
    lathe(mb, [(-h * 0.30, 0.0001), (-h * 0.30, rim - 0.02), (-h * 0.42, rim - 0.02), (-h * 0.42, 0.0001)],
          seg, 'Rubber', loop=True, smooth=False)
    if P.get('wheel_style') == 'steel':
        lathe(mb, [(h * 0.62, rim - 0.022), (h * 0.50, rim * 0.80), (h * 0.66, rim * 0.62), (h * 0.66, 0.0001)],
              seg, 'Chrome', loop=False, smooth=True)
        for i in range(8):
            a = 2 * pi * i / 8
            c = Vector((h * 0.60, cos(a) * rim * 0.71, sin(a) * rim * 0.71))
            bmh = [mb.add_v(c + Vector((0.004, dy, dz))) for dy, dz in
                   ((-0.022 * cos(a) - 0.012 * -sin(a), -0.022 * sin(a) - 0.012 * cos(a)),
                    (0.022 * cos(a) - 0.012 * -sin(a), 0.022 * sin(a) - 0.012 * cos(a)),
                    (0.022 * cos(a) + 0.012 * -sin(a), 0.022 * sin(a) + 0.012 * cos(a)),
                    (-0.022 * cos(a) + 0.012 * -sin(a), -0.022 * sin(a) + 0.012 * cos(a)))]
            mb.add_f(bmh, 'Rubber', False)
    # spokes
    ns = P.get('spokes', 5) if P.get('wheel_style') != 'steel' else 0
    sw0, sw1 = P.get('spoke_w', (0.05, 0.065))
    r0, r1 = 0.05, rim - 0.018
    for i in range(ns):
        a = 2 * pi * i / ns + pi / 2
        cdir = Vector((0, cos(a), sin(a)))
        pdir = Vector((0, -sin(a), cos(a)))
        xf0, xf1 = h * 0.78, h * 0.55  # dished face: hub further out than the rim end
        dep = 0.03
        corners = []
        for rr_, ww, xf in ((r0, sw0, xf0), (r1, sw1, xf1)):
            for sgn in (-1, 1):
                base = cdir * rr_ + pdir * (sgn * ww / 2)
                corners.append((Vector((xf, 0, 0)) + base, Vector((xf - dep, 0, 0)) + base))
        f0, b0 = corners[0]
        f1, b1 = corners[1]
        f2, b2 = corners[2]
        f3, b3 = corners[3]
        ids = [mb.add_v(p) for p in (f0, f1, f3, f2, b0, b1, b3, b2)]
        F = lambda *k: mb.add_f([ids[j] for j in k], 'Chrome', False)
        F(0, 1, 2, 3)
        F(7, 6, 5, 4)
        F(0, 4, 5, 1)
        F(1, 5, 6, 2)
        F(2, 6, 7, 3)
        F(3, 7, 4, 0)
    # hub cap
    lathe(mb, [(h * 0.60, 0.0001), (h * 0.60, 0.075), (h * 0.86, 0.065), (h * 0.92, 0.0001)],
          12, 'Chrome', loop=True)
    ob = mb.obj(name)
    smooth_angle(ob, 40)
    if side < 0:
        ob.data.transform(Matrix.Rotation(pi, 4, 'Z'))
    return ob


def side_mirror(car, s):
    P = car.P
    t = P['mirror_t']
    sec = car.section(t)
    xs, zs = sec[8]
    y = car.y(t)
    out = P.get('mirror_out', 0.15)
    k = P.get('mirror_scale', (1.0, 1.0))
    hm = P.get('mirror_mat', 'Paint')
    zc = zs + 0.09 * k[1]
    parts = [
        box('mh', (s * (xs + out), y + 0.02, zc), (0.21 * k[0], 0.10, 0.125 * k[1]), hm, bevel=0.04, seg=3),
        box('mg', (s * (xs + out + 0.005), y + 0.072, zc), (0.17 * k[0], 0.008, 0.095 * k[1]), 'Chrome', bevel=0.02,
            seg=2),
        box('ma', (s * (xs + (out - 0.09) / 2), y + 0.01, zs + 0.05), (out + 0.03, 0.07, 0.045), 'Plastic',
            bevel=0.012, seg=2),
        box('ms', (s * (xs - 0.005), y - 0.02, zs + 0.06), (0.03, 0.16, 0.12), 'Plastic', bevel=0.01, seg=1),
    ]
    return parts


def door_handle(surf, car, t, s, zoff=0.075):
    sec = car.section(t)
    zs = sec[8][1]
    z = zs - zoff
    loc, n, idx, dist = surf.hit((s * 3.0, car.y(t), z), (-s, 0, 0), 6.0)
    if loc is None:
        return None
    c = loc + n * 0.010
    return box('dh', c, (0.02, 0.13, 0.024), 'Chrome', bevel=0.009, seg=2)


def place_on(surf, origin, d, off=0.004):
    loc, n, idx, dist = surf.hit(origin, d, 10.0)
    if loc is None:
        return Vector(origin)
    return loc + n * off


def build_car(P):
    MAT_OVERRIDE['Paint'] = dict(color=P.get('paint', (0.45, 0.015, 0.02)))
    car = CarBody(P)
    body = car.build()
    L = car.L
    # ---- wheel arches (boolean) with a dark liner
    cut_parts = []
    for t in (car.fa, car.ra):
        xw = car.wheel_x(t)
        for s in (-1, 1):
            x0 = s * (xw - P['tw'] / 2 - 0.07)
            x1 = s * (car.f_hw(t) + 0.4)
            cut_parts.append(cyl('cut', (x0, car.y(t), P['r'] + P.get('arch_lift', 0.02)),
                                 (x1, car.y(t), P['r'] + P.get('arch_lift', 0.02)),
                                 P['r'] + P['arch_gap'], 44, 'Plastic', smooth=False))
    cutter = join(cut_parts, 'Cutter')
    add_mod(body, 'BOOLEAN', operation='DIFFERENCE', solver='EXACT', object=cutter, material_mode='TRANSFER')
    apply_mods(body)
    delete(cutter)
    smooth_angle(body, 32)
    surf = Surf(body)
    parts = [body]
    yF, yR = car.y(0.0), car.y(L)

    # ---- lights, grilles, trims (projected decals)
    for spec in P.get('decals', []):
        t = spec['t']
        cx = spec.get('x', 0.0)
        cz = spec['z']
        dirv = Vector(spec['dir'])
        sym = spec.get('sym', cx != 0.0)
        layers = spec['layers'] if 'layers' in spec else [(spec['mat'], 1.0, spec.get('offset', 0.004))]
        for mat, sc, off in layers:
            ol = [(a * sc, b * sc) for a, b in spec['outline']]
            for s in ((1, -1) if sym else (1,)):
                c = (s * cx, car.y(t), cz)
                dv = (s * dirv.x, dirv.y, dirv.z)
                o = ol if s > 0 else mirror_outline(ol)
                ob = decal('dec', surf, c, dv, o, mat, offset=off, thick=spec.get('thick', 0.0),
                           rings=spec.get('rings', 2), accept=spec.get('accept', ('Paint', 'Plastic', 'Interior')))
                if ob:
                    parts.append(ob)
    # ---- strips along the side (rub strips, livery, sliding door rail ...)
    for spec in P.get('strips', []):
        for s in (1, -1):
            if spec.get('side') and spec['side'] != s:
                continue
            d = (-s, 0.0, 0.0)
            tf = spec['bfun']
            ta, tb = spec['t']
            v2, faces = grid_geom(ta, tb, spec.get('nu', 40), lambda a: tf(a), spec.get('nv', 2))
            # frame for dir (-s,0,0): u = s*Y, so a -> s*y
            v2 = [(s * car.y(a), b) for a, b in v2]
            ob = project_mesh('strip', v2, faces, surf, (0, 0, 0), d, spec['mat'], spec.get('offset', 0.003),
                              spec.get('thick', 0.004), spec.get('accept', ('Paint',)))
            if ob:
                parts.append(ob)
    # ---- mirrors, handles, antenna, exhaust
    for s in (1, -1):
        parts += side_mirror(car, s)
        for t in P.get('handles', []):
            parts.append(door_handle(surf, car, t, s, P.get('handle_z', 0.075)))
    if P.get('antenna_t'):
        t = P['antenna_t']
        zt = car.f_zt(t)
        fin = box('ant', (0, car.y(t), zt + 0.025), (0.05, 0.16, 0.07), 'Plastic', bevel=0.02, seg=2)
        for v in fin.data.vertices:
            k = (v.co.y - (car.y(t) - 0.08)) / 0.16
            v.co.z = zt + (v.co.z - zt) * (1.0 - 0.75 * k)
        parts.append(fin)
    for ex in P.get('exhaust', []):
        x, z = ex
        parts.append(cyl('ex', (x, yR - 0.30, z), (x, yR + 0.03, z), 0.032, 14, 'Chrome'))
        parts.append(cyl('exi', (x, yR + 0.025, z), (x, yR + 0.033, z), 0.025, 14, 'Interior'))
    for fn in P.get('extra_parts', []):
        parts += [o for o in fn(car, surf) if o is not None]

    body = join(parts, 'Body')
    smooth_angle(body, 35)

    out = [body]
    # ---- wheels
    for nm, t, s in (('Wheel_FL', car.fa, -1), ('Wheel_FR', car.fa, 1), ('Wheel_RL', car.ra, -1), ('Wheel_RR', car.ra, 1)):
        w = build_wheel(nm, P, s)
        w.location = (s * car.wheel_x(t), car.y(t), P['r'])
        out.append(w)
    # ---- plates
    pf = place_on(surf, (0, yF - 2.0, P['plate_f_z']), (0, 1, 0), 0.004)
    pr = place_on(surf, (0, yR + 2.0, P['plate_r_z']), (0, -1, 0), 0.004)
    out.append(empty('Plate_F', pf))
    out.append(empty('Plate_R', pr))
    for fn in P.get('separate_parts', []):
        out += [o for o in fn(car, surf) if o is not None]
    return out


# ----------------------------------------------------------------------------- car specs
def headlight_outline(w, h, sweep=0.03):
    pts = [(-w / 2, -h * 0.35), (-w / 2 + 0.02, h * 0.35), (0.0, h * 0.5), (w * 0.35, h * 0.5 + sweep),
           (w / 2, h * 0.3 + sweep), (w / 2 - 0.01, -h * 0.2), (w * 0.3, -h * 0.5), (-w * 0.3, -h * 0.5)]
    return chaikin(pts, 2)


def front_lights(x, z, w, h, dirx=-0.45, t=0.10, sweep=0.03, proj=True):
    d = (dirx, 1, -0.25)
    out = [dict(t=t, x=x, z=z, dir=d, outline=headlight_outline(w, h, sweep),
                layers=[('Plastic', 1.10, 0.004), ('Headlight', 1.0, 0.008)])]
    if proj:
        for px, pr in ((-0.20, 0.27), (0.10, 0.23)):
            out.append(dict(t=t, x=x + w * px, z=z + 0.003, dir=d, outline=ellipse(h * pr, h * pr, 12),
                            layers=[('Chrome', 1.0, 0.011), ('Headlight', 0.62, 0.014)]))
        out.append(dict(t=t, x=x + w * 0.05, z=z - h * 0.36, dir=d, outline=rrect(w * 0.62, h * 0.10, h * 0.05, 2),
                        mat='Chrome', offset=0.011))
    return out


def side_strip(t0, t1, z0, z1, mat='Plastic', thick=0.008, offset=0.002, side=None, nu=40, accept=('Paint',)):
    return dict(t=(t0, t1), bfun=lambda a: (z0, z1), mat=mat, thick=thick, offset=offset, side=side, nu=nu,
                accept=accept)


def roof_spoiler(t0, t1, drop=0.0):
    def fn(car, surf):
        tm = 0.5 * (t0 + t1)
        zt = car.f_zt(t0)
        w = car.f_wr(tm) - car.P['rr'] * 0.8
        bm = bmesh.new()
        y0, y1 = car.y(t0), car.y(t1) + 0.02
        pts = [(y0, zt - 0.03), (y0 + 0.03, zt + 0.012), (y1, zt + 0.004 - drop), (y1 + 0.01, zt - 0.035 - drop)]
        vs = []
        for x in (-w, w):
            vs.append([bm.verts.new((x, y, z)) for y, z in pts])
        bm.faces.new(vs[0][::-1])
        bm.faces.new(vs[1])
        for i in range(4):
            i2 = (i + 1) % 4
            bm.faces.new((vs[0][i], vs[0][i2], vs[1][i2], vs[1][i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        ob = bm_obj('spoiler', bm, ['Paint'])
        add_mod(ob, 'BEVEL', width=0.012, segments=2, limit_method='ANGLE')
        apply_mods(ob)
        return [ob]
    return fn


HATCH = dict(
    name='car_hatch', paint=(0.42, 0.012, 0.018),
    L=4.05, fo=0.80, wb=2.58, r=0.31, tw=0.195, rim_r=0.20, spokes=5, wheel_in=0.025,
    arch_gap=0.05, dt=0.085, rf=0.10, rb=0.08, rr=0.06, crown=0.03, sh_in=0.05, step=0.025, bulge=0.012,
    rocker_mat='Plastic',
    ztop=[(0, 0.62), (0.04, 0.70), (0.12, 0.765), (0.5, 0.84), (0.9, 0.90), (1.08, 0.93), (1.15, 0.97),
          (1.45, 1.17), (1.75, 1.36), (1.90, 1.42), (2.1, 1.448), (2.6, 1.45), (3.1, 1.43), (3.45, 1.395),
          (3.56, 1.38), (3.62, 1.33), (3.86, 0.98), (3.92, 0.92), (3.96, 0.83), (3.99, 0.73), (4.03, 0.645),
          (4.05, 0.61)],
    zbot=[(0, 0.28), (0.08, 0.23), (0.3, 0.20), (0.8, 0.185), (3.4, 0.185), (3.85, 0.22), (4.0, 0.28), (4.05, 0.32)],
    hw=[(0, 0.70), (0.04, 0.76), (0.12, 0.81), (0.3, 0.85), (0.6, 0.872), (1.0, 0.875), (3.35, 0.875),
        (3.7, 0.868), (3.95, 0.85), (4.05, 0.80)],
    belt=[(0, 0.60), (0.15, 0.73), (0.5, 0.80), (0.9, 0.86), (1.08, 0.895), (1.2, 0.93), (1.5, 0.955),
          (2.5, 0.975), (3.2, 1.0), (3.6, 1.035), (3.86, 1.0), (4.05, 0.62)],
    wr=[(0, 0.46), (0.15, 0.60), (0.5, 0.67), (1.0, 0.70), (1.12, 0.71), (1.5, 0.68), (1.9, 0.64), (2.1, 0.63),
        (3.0, 0.62), (3.5, 0.60), (3.62, 0.60), (3.86, 0.64), (3.96, 0.68), (4.05, 0.62)],
    side_glass=[(1.22, 2.20), (2.30, 3.00), (3.04, 3.40)], bpillar=[(2.20, 2.30), (3.00, 3.04)],
    windshield=(1.12, 1.93), ws_frame=[(1.12, 1.16)], rear_glass=(3.60, 3.87),
    seams=[1.16, 2.25, 3.02], top_seams=[0.17],
    mirror_t=1.30, handles=[2.06, 2.86], antenna_t=3.30, exhaust=[(-0.45, 0.25)],
    plate_f_z=0.47, plate_r_z=0.50,
    decals=front_lights(0.55, 0.715, 0.46, 0.15) + [
        # upper grille slot with a chrome bar, lower intake, fog lamps
        dict(t=0.0, x=0.0, z=0.625, dir=(0, 1, -0.25), outline=rrect(0.66, 0.085, 0.035), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.648, dir=(0, 1, -0.25), outline=rrect(0.60, 0.014, 0.006), mat='Chrome',
             sym=False, offset=0.008),
        dict(t=0.0, x=0.0, z=0.40, dir=(0, 1, 0.1), outline=chaikin(
            [(-0.50, 0.065), (0.50, 0.065), (0.42, -0.065), (-0.42, -0.065)], 1), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.40, dir=(0, 1, 0.1), outline=rrect(0.80, 0.012, 0.005), mat='Chrome',
             sym=False, offset=0.007),
        dict(t=0.0, x=0.61, z=0.40, dir=(-0.4, 1, 0.1), outline=ellipse(0.05, 0.036, 12),
             layers=[('Plastic', 1.35, 0.003), ('Headlight', 1.0, 0.006)]),
        # taillights wrapping the rear corners
        dict(t=3.96, x=0.63, z=0.90, dir=(-0.65, -1, 0), outline=chaikin(
            [(-0.19, -0.10), (0.15, -0.085), (0.19, 0.12), (-0.13, 0.115)], 2),
            layers=[('Plastic', 1.05, 0.004), ('Taillight', 1.0, 0.008)]),
        dict(t=3.96, x=0.63, z=0.87, dir=(-0.65, -1, 0), outline=rrect(0.20, 0.03, 0.01),
             mat='Headlight', offset=0.012),
        # tailgate: bumper shut line, plate recess, chrome handle strip
        dict(t=4.05, x=0.0, z=0.615, dir=(0, -1, 0), outline=rrect(1.30, 0.008, 0.003), mat='Interior',
             sym=False, offset=0.003),
        dict(t=4.05, x=0.0, z=0.50, dir=(0, -1, 0), outline=rrect(0.58, 0.17, 0.03), mat='Plastic',
             sym=False, offset=0.003),
        dict(t=4.05, x=0.0, z=0.66, dir=(0, -1, 0), outline=rrect(0.34, 0.022, 0.01), mat='Chrome',
             sym=False, offset=0.005),
        # rear bumper: dark diffuser and reflectors
        dict(t=4.05, x=0.0, z=0.33, dir=(0, -1, 0.15), outline=rrect(1.25, 0.11, 0.04), mat='Plastic', sym=False),
        dict(t=4.05, x=0.62, z=0.45, dir=(-0.3, -1, 0), outline=rrect(0.10, 0.025, 0.01), mat='Taillight',
             offset=0.005),
    ],
    extra_parts=[roof_spoiler(3.50, 3.62, 0.01)],
)


SEDAN = dict(
    name='car_sedan', paint=(0.03, 0.06, 0.13),
    L=4.70, fo=0.92, wb=2.78, r=0.32, tw=0.215, rim_r=0.215, spokes=5, spoke_w=(0.030, 0.042), wheel_in=0.03,
    arch_gap=0.05, dt=0.085, rf=0.11, rb=0.10, rr=0.06, crown=0.035, sh_in=0.05, step=0.025, bulge=0.012,
    rocker_mat='Plastic', belt_mat='Chrome',
    ztop=[(0, 0.64), (0.05, 0.70), (0.15, 0.75), (0.5, 0.82), (0.9, 0.88), (1.25, 0.93), (1.40, 0.955),
          (1.50, 1.00), (1.85, 1.25), (2.12, 1.42), (2.30, 1.462), (2.7, 1.47), (3.05, 1.455), (3.28, 1.42),
          (3.52, 1.30), (3.80, 1.10), (3.90, 1.065), (4.3, 1.075), (4.57, 1.065), (4.63, 1.02), (4.675, 0.92),
          (4.70, 0.72)],
    zbot=[(0, 0.30), (0.1, 0.24), (0.4, 0.205), (0.92, 0.19), (3.7, 0.19), (4.3, 0.22), (4.62, 0.30), (4.70, 0.36)],
    hw=[(0, 0.72), (0.05, 0.79), (0.15, 0.845), (0.4, 0.89), (0.8, 0.908), (1.2, 0.91), (3.9, 0.91),
        (4.35, 0.90), (4.60, 0.87), (4.70, 0.80)],
    belt=[(0, 0.62), (0.15, 0.74), (0.6, 0.84), (1.25, 0.92), (1.40, 0.94), (1.6, 0.96), (2.5, 0.99), (3.3, 1.02),
          (3.85, 1.045), (4.57, 1.05), (4.675, 0.95), (4.70, 0.72)],
    wr=[(0, 0.50), (0.2, 0.66), (0.8, 0.76), (1.25, 0.78), (1.40, 0.78), (1.85, 0.72), (2.2, 0.68), (3.0, 0.67),
        (3.35, 0.68), (3.85, 0.76), (4.5, 0.80), (4.7, 0.72)],
    side_glass=[(1.52, 2.42), (2.52, 3.26), (3.30, 3.46)], bpillar=[(2.42, 2.52), (3.26, 3.30)],
    windshield=(1.40, 2.15), ws_frame=[(1.40, 1.44)], rear_glass=(3.34, 3.84),
    seams=[1.46, 2.47, 3.36], top_seams=[0.20, 3.90],
    mirror_t=1.58, handles=[2.26, 3.10], antenna_t=3.18, exhaust=[(-0.52, 0.26)],
    plate_f_z=0.46, plate_r_z=0.56,
    decals=front_lights(0.58, 0.745, 0.50, 0.13, sweep=0.04, t=0.12) + [
        dict(t=0.0, x=0.0, z=0.615, dir=(0, 1, -0.2), outline=chaikin(
            [(-0.40, 0.07), (0.40, 0.07), (0.34, -0.08), (-0.34, -0.08)], 1),
            layers=[('Chrome', 1.07, 0.003), ('Plastic', 1.0, 0.006)], sym=False),
        dict(t=0.0, x=0.0, z=0.635, dir=(0, 1, -0.2), outline=rrect(0.70, 0.012, 0.005), mat='Chrome', sym=False,
             offset=0.009),
        dict(t=0.0, x=0.0, z=0.595, dir=(0, 1, -0.2), outline=rrect(0.64, 0.012, 0.005), mat='Chrome', sym=False,
             offset=0.009),
        dict(t=0.0, x=0.0, z=0.37, dir=(0, 1, 0.1), outline=rrect(1.0, 0.11, 0.05), mat='Plastic', sym=False),
        dict(t=0.0, x=0.64, z=0.38, dir=(-0.45, 1, 0.1), outline=rrect(0.12, 0.05, 0.02),
             layers=[('Plastic', 1.3, 0.003), ('Headlight', 1.0, 0.006)]),
        dict(t=4.62, x=0.62, z=0.935, dir=(-0.6, -1, 0), outline=chaikin(
            [(-0.22, -0.06), (0.17, -0.07), (0.23, 0.06), (-0.20, 0.07)], 2),
            layers=[('Plastic', 1.05, 0.004), ('Taillight', 1.0, 0.008)]),
        dict(t=4.62, x=0.62, z=0.925, dir=(-0.6, -1, 0), outline=rrect(0.18, 0.022, 0.01), mat='Headlight',
             offset=0.009),
        dict(t=4.70, x=0.0, z=0.92, dir=(0, -1, 0), outline=rrect(0.62, 0.025, 0.012), mat='Chrome', sym=False,
             offset=0.005),
        dict(t=4.70, x=0.0, z=0.78, dir=(0, -1, 0), outline=rrect(1.50, 0.008, 0.003), mat='Interior', sym=False,
             offset=0.003),
        dict(t=4.70, x=0.0, z=0.56, dir=(0, -1, 0), outline=rrect(0.58, 0.16, 0.03), mat='Plastic', sym=False,
             offset=0.003),
        dict(t=4.70, x=0.0, z=0.34, dir=(0, -1, 0.15), outline=rrect(1.30, 0.10, 0.04), mat='Plastic', sym=False),
        dict(t=4.70, x=0.64, z=0.44, dir=(-0.3, -1, 0), outline=rrect(0.10, 0.025, 0.01), mat='Taillight',
             offset=0.005),
    ],
)

POLICE_LIVERY_Z = (0.36, 0.64)


def police_parts(car, surf):
    out = []
    t0, t1 = 2.30, 2.58
    tm = 0.5 * (t0 + t1)
    zt = car.f_zt(tm)
    y0 = car.y(tm)
    out.append(box('bar_base', (0, y0, zt + 0.035), (1.18, 0.26, 0.07), 'Plastic', bevel=0.025, seg=2))
    out.append(box('bar_mid', (0, y0, zt + 0.115), (0.22, 0.22, 0.10), 'Chrome', bevel=0.02, seg=2))
    for s in (-1, 1):
        out.append(box('bar_feet', (s * 0.48, y0, zt - 0.005), (0.10, 0.20, 0.04), 'Plastic', bevel=0.01, seg=1))
    # "POLICE" on the front doors (white on the blue band) and on the hood (blue)
    for s in (1, -1):
        out.append(text_decal('txt', surf, 'POLICE', 0.20, (s * 1.0, car.y(1.98), 0.50), (-s, 0, 0),
                              'LiveryWhite', offset=0.008, thick=0.0, res=2, accept=('Paint',)))
    out.append(text_decal('txt', surf, 'POLICE', 0.30, (0.0, car.y(0.62), 1.2), (0, 0.25, -1), 'Livery',
                          up=(0, 1, 0), offset=0.005, thick=0.0, res=2, accept=('Paint',)))
    # front and rear blue flashers in the grille / bumper
    for s in (1, -1):
        out.append(decal('fl', surf, (s * 0.26, car.y(0.0), 0.37), (0, 1, 0.1), rrect(0.12, 0.035, 0.012),
                         'SirenBlue', offset=0.008, accept=('Paint', 'Plastic')))
    return out


def police_sirens(car, surf):
    tm = 0.5 * (2.30 + 2.58)
    zt = car.f_zt(tm)
    y0 = car.y(tm)
    out = []
    for nm, s in (('Siren_L', -1), ('Siren_R', 1)):
        c = Vector((s * 0.33, y0, zt + 0.115))
        ob = box(nm, c, (0.42, 0.22, 0.10), 'SirenBlue', bevel=0.035, seg=3)
        smooth_angle(ob, 40)
        set_origin(ob, c)
        out.append(ob)
    return out


POLICE = dict(SEDAN, name='car_police', paint=(0.80, 0.80, 0.80), spokes=6, spoke_w=(0.04, 0.05), dt=0.095,
              mirror_mat='Paint', antenna_t=None,
              strips=[
                  dict(t=(1.34, 3.29), bfun=lambda a: POLICE_LIVERY_Z, mat='Livery', thick=0.0, offset=0.004,
                       nu=44, nv=2, accept=('Paint',)),
                  dict(t=(0.30, 4.52), bfun=lambda a: (0.735, 0.765), mat='Livery', thick=0.0, offset=0.004,
                       nu=64, nv=1, accept=('Paint',)),
              ],
              extra_parts=[police_parts], separate_parts=[police_sirens])


def taxi_parts(car, surf):
    tm = 2.55
    zt = car.f_zt(tm)
    y0 = car.y(tm)
    c = Vector((0, y0, zt + 0.10))
    sign = box('sign', c, (0.56, 0.17, 0.14), 'TaxiSign', bevel=0.03, seg=3)
    ssurf = Surf(sign)
    out = [sign, box('sign_base', (0, y0, zt + 0.018), (0.50, 0.15, 0.04), 'Plastic', bevel=0.01, seg=1)]
    for dy, d in ((-1, (0, 1, 0)), (1, (0, -1, 0))):
        out.append(text_decal('txt', ssurf, 'TAXI', 0.085, (0, y0 + dy * 0.2, c.z + 0.012), d, 'Plastic',
                              offset=0.003, accept=('TaxiSign',), bold=0.004))
    # tariff lights A B C under the front text
    for i, m in enumerate(('Headlight', 'Taillight', 'SirenBlue')):
        out.append(decal('lamp', ssurf, ((i - 1) * 0.07, y0 - 0.2, c.z - 0.045), (0, 1, 0), rrect(0.045, 0.02, 0.006),
                         m, offset=0.003, accept=('TaxiSign',)))
    return out


TAXI = dict(SEDAN, name='car_taxi', paint=(0.015, 0.015, 0.018), spokes=5, extra_parts=[taxi_parts])

VAN = dict(
    name='car_van', paint=(0.82, 0.82, 0.80),
    L=5.30, fo=0.95, wb=3.40, r=0.345, tw=0.215, rim_r=0.205, wheel_style='steel', wheel_in=0.04,
    arch_gap=0.055, dt=0.10, rf=0.14, rb=0.05, rr=0.10, crown=0.04, sh_in=0.05, step=0.02, bulge=0.008,
    rocker_mat='Plastic', mirror_out=0.20, mirror_scale=(1.15, 2.2), mirror_mat='Plastic', mirror_t=1.36,
    ztop=[(0, 0.80), (0.05, 0.92), (0.2, 1.02), (0.55, 1.12), (0.82, 1.17), (1.0, 1.42), (1.25, 1.84),
          (1.42, 2.22), (1.55, 2.38), (1.75, 2.44), (2.2, 2.45), (5.0, 2.45), (5.2, 2.43), (5.28, 2.39), (5.30, 2.34)],
    zbot=[(0, 0.36), (0.2, 0.29), (0.95, 0.27), (4.35, 0.27), (5.0, 0.31), (5.3, 0.38)],
    hw=[(0, 0.90), (0.05, 0.96), (0.2, 0.995), (0.5, 1.015), (1.0, 1.025), (5.2, 1.025), (5.3, 1.0)],
    belt=[(0, 0.80), (0.3, 1.0), (0.82, 1.14), (1.3, 1.22), (2.0, 1.25), (5.3, 1.25)],
    wr=[(0, 0.6), (0.4, 0.88), (0.82, 0.93), (1.3, 0.90), (1.6, 0.935), (2.0, 0.955), (5.3, 0.955)],
    side_glass=[(1.30, 1.93)], bpillar=[], windshield=(0.84, 1.48), ws_frame=[(0.84, 0.88)],
    rear_glass=(9.0, 9.1), seams=[1.27, 1.97, 3.08], seams_up=[1.97, 3.08], top_seams=[0.14],
    handles=[1.84, 2.10], handle_z=0.09, antenna_t=None, exhaust=[(-0.62, 0.32)],
    plate_f_z=0.50, plate_r_z=0.52,
    extra_t=[5.27],
    decals=front_lights(0.72, 0.95, 0.42, 0.20, dirx=-0.35, t=0.08, sweep=0.04) + [
        dict(t=0.0, x=0.0, z=0.88, dir=(0, 1, -0.2), outline=rrect(1.06, 0.22, 0.05), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.92, dir=(0, 1, -0.2), outline=rrect(1.0, 0.018, 0.008), mat='Chrome', sym=False,
             offset=0.008),
        dict(t=0.0, x=0.0, z=0.84, dir=(0, 1, -0.2), outline=rrect(1.0, 0.018, 0.008), mat='Chrome', sym=False,
             offset=0.008),
        dict(t=0.0, x=0.0, z=0.50, dir=(0, 1, 0), outline=rrect(1.95, 0.30, 0.08), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.43, dir=(0, 1, 0), outline=rrect(0.9, 0.08, 0.03), mat='Interior', sym=False,
             offset=0.006),
        dict(t=0.0, x=0.75, z=0.47, dir=(-0.3, 1, 0), outline=ellipse(0.05, 0.04, 12), mat='Headlight',
             offset=0.007),
        # rear: tall lights in the pillars, door split, handles, bumper
        dict(t=5.27, x=0.95, z=1.00, dir=(-0.5, -1, 0), outline=rrect(0.13, 0.52, 0.03),
             layers=[('Plastic', 1.06, 0.004), ('Taillight', 1.0, 0.008)]),
        dict(t=5.27, x=0.95, z=0.86, dir=(-0.5, -1, 0), outline=rrect(0.10, 0.08, 0.02), mat='Headlight',
             offset=0.009),
        dict(t=5.30, x=0.0, z=1.50, dir=(0, -1, 0), outline=rrect(0.012, 1.95, 0.004), mat='Interior', sym=False,
             offset=0.003),
        dict(t=5.30, x=0.09, z=1.20, dir=(0, -1, 0), outline=rrect(0.04, 0.16, 0.015), mat='Plastic',
             offset=0.006),
        dict(t=5.30, x=0.0, z=0.45, dir=(0, -1, 0), outline=rrect(2.0, 0.26, 0.05), mat='Plastic', sym=False),
        dict(t=5.30, x=0.0, z=2.25, dir=(0, -1, 0), outline=rrect(0.30, 0.035, 0.015), mat='Taillight', sym=False,
             offset=0.005),
    ],
    strips=[
        side_strip(0.25, 5.05, 0.58, 0.70, thick=0.012, nu=60),
        dict(t=(3.10, 4.80), bfun=lambda a: (1.20, 1.235), mat='Plastic', thick=0.012, offset=0.002, side=1, nu=20,
             accept=('Paint',)),
    ],
)

SPORT = dict(
    name='car_sport', paint=(0.85, 0.55, 0.02),
    L=4.45, fo=0.95, wb=2.60, r=0.335, tw=0.25, rim_r=0.245, spokes=10, spoke_w=(0.022, 0.03), wheel_in=0.02,
    arch_gap=0.045, dt=0.075, rf=0.10, rb=0.08, rr=0.07, crown=0.03, sh_in=0.06, step=0.02, bulge=0.015,
    rocker_mat='Plastic', mirror_out=0.13, mirror_scale=(1.0, 0.8),
    ztop=[(0, 0.50), (0.05, 0.56), (0.2, 0.62), (0.8, 0.74), (1.45, 0.85), (1.6, 0.90), (1.9, 1.04), (2.15, 1.15),
          (2.35, 1.19), (2.65, 1.20), (3.0, 1.15), (3.3, 1.07), (3.62, 0.99), (3.75, 0.965), (4.2, 0.95),
          (4.36, 0.96), (4.42, 0.90), (4.45, 0.76)],
    zbot=[(0, 0.20), (0.15, 0.14), (0.5, 0.125), (4.0, 0.125), (4.3, 0.16), (4.45, 0.26)],
    hw=[(0, 0.76), (0.06, 0.85), (0.2, 0.905), (0.5, 0.935), (0.95, 0.945), (1.4, 0.93), (2.2, 0.925),
        (2.8, 0.955), (3.55, 0.975), (4.0, 0.97), (4.35, 0.93), (4.45, 0.86)],
    belt=[(0, 0.48), (0.3, 0.64), (1.0, 0.77), (1.45, 0.83), (2.4, 0.87), (3.3, 0.92), (3.7, 0.95), (4.3, 0.94),
          (4.45, 0.72)],
    wr=[(0, 0.45), (0.5, 0.74), (1.4, 0.76), (1.8, 0.66), (2.4, 0.585), (3.1, 0.57), (3.6, 0.64), (4.0, 0.80),
        (4.45, 0.72)],
    side_glass=[(1.60, 2.72), (2.77, 3.22)], bpillar=[(2.72, 2.77)], windshield=(1.45, 2.20),
    ws_frame=[(1.45, 1.49)], rear_glass=(3.12, 3.66), seams=[1.52, 2.92], top_seams=[0.16, 3.78],
    mirror_t=1.70, handles=[2.70], handle_z=0.06, antenna_t=None,
    exhaust=[(-0.46, 0.24), (-0.36, 0.24), (0.36, 0.24), (0.46, 0.24)],
    plate_f_z=0.36, plate_r_z=0.58,
    decals=[
        dict(t=0.10, x=0.62, z=0.60, dir=(-0.5, 1, -0.4), outline=chaikin(
            [(-0.22, -0.02), (-0.18, 0.04), (0.10, 0.05), (0.22, 0.035), (0.20, -0.03), (0.0, -0.045)], 2),
            layers=[('Plastic', 1.10, 0.003), ('Headlight', 1.0, 0.006)]),
        dict(t=0.10, x=0.62, z=0.585, dir=(-0.5, 1, -0.4), outline=rrect(0.34, 0.012, 0.005), mat='Chrome',
             offset=0.009),
        dict(t=0.0, x=0.0, z=0.50, dir=(0, 1, -0.3), outline=rrect(0.60, 0.07, 0.03), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.30, dir=(0, 1, 0.1), outline=rrect(0.80, 0.11, 0.04), mat='Plastic', sym=False),
        dict(t=0.0, x=0.0, z=0.30, dir=(0, 1, 0.1), outline=rrect(0.74, 0.012, 0.005), mat='Chrome', sym=False,
             offset=0.008),
        dict(t=0.05, x=0.64, z=0.31, dir=(-0.35, 1, 0.0), outline=rrect(0.20, 0.10, 0.035), mat='Plastic'),
        # side vents behind the front wheels
        dict(t=1.48, x=0.95, z=0.52, dir=(-1, 0, 0), outline=chaikin(
            [(-0.12, 0.06), (0.12, 0.03), (0.12, -0.04), (-0.12, -0.05)], 1), mat='Plastic', up=(0, 0, 1)),
        # rear: thin light bar and diffuser
        dict(t=4.40, x=0.58, z=0.865, dir=(-0.6, -1, 0), outline=chaikin(
            [(-0.22, -0.035), (0.20, -0.04), (0.24, 0.045), (-0.20, 0.04)], 2),
            layers=[('Plastic', 1.08, 0.004), ('Taillight', 1.0, 0.008)]),
        dict(t=4.45, x=0.0, z=0.87, dir=(0, -1, 0.2), outline=rrect(0.72, 0.016, 0.006), mat='Taillight',
             sym=False, offset=0.006),
        dict(t=4.45, x=0.0, z=0.58, dir=(0, -1, 0), outline=rrect(0.56, 0.15, 0.03), mat='Plastic', sym=False,
             offset=0.003),
        dict(t=4.45, x=0.0, z=0.27, dir=(0, -1, 0.2), outline=rrect(1.50, 0.16, 0.04), mat='Plastic', sym=False),
    ],
    extra_parts=[roof_spoiler(4.22, 4.38, -0.03)],
)

# ----------------------------------------------------------------------------- export & stats
def mesh_tris(objs):
    n = 0
    for o in objs:
        if o.type == 'MESH':
            o.data.calc_loop_triangles()
            n += len(o.data.loop_triangles)
    return n


def world_bbox(objs):
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        if o.type != 'MESH':
            continue
        mw = o.matrix_world
        for v in o.data.vertices:
            p = mw @ v.co
            lo = Vector((min(lo.x, p.x), min(lo.y, p.y), min(lo.z, p.z)))
            hi = Vector((max(hi.x, p.x), max(hi.y, p.y), max(hi.z, p.z)))
    return lo, hi


def export_glb(name, objs):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    path = os.path.join(OUT_DIR, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True,
                              export_yup=True, export_cameras=False, export_lights=False,
                              export_extras=False, export_materials='EXPORT')
    return path


# ----------------------------------------------------------------------------- preview
def setup_world(strength=1.0):
    w = bpy.data.worlds.new('Sky')
    if w.node_tree is None:
        w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    nt.links.new(bg.outputs[0], out.inputs[0])
    cr = ramp.color_ramp
    cr.elements[0].position = 0.45
    cr.elements[0].color = (0.30, 0.31, 0.33, 1)
    cr.elements[1].position = 0.75
    cr.elements[1].color = (0.32, 0.48, 0.80, 1)
    e = cr.elements.new(0.52)
    e.color = (0.78, 0.82, 0.88, 1)
    bg.inputs['Strength'].default_value = strength
    bpy.context.scene.world = w


VIEWS = {
    'fl': Vector((-0.85, -1.15, 0.42)),
    'rr': Vector((0.95, 1.05, 0.40)),
    'side': Vector((-1.0, 0.0, 0.10)),
    'front': Vector((0.0, -1.0, 0.18)),
    'top': Vector((0.0001, 0.0001, 1.0)),
    'low': Vector((-0.6, -1.0, 0.12)),
}


def render_preview(name, objs, path, view='fl', res=(1280, 800), lens=50, ground=True, sun_rot=(42, 12, -38),
                   zoom=1.4, target=None):
    sc = bpy.context.scene
    if ENGINE == 'eevee':
        sc.render.engine = 'BLENDER_EEVEE'
        for k, v in (('taa_render_samples', 48), ('use_raytracing', True)):
            try:
                setattr(sc.eevee, k, v)
            except Exception:
                pass
    else:
        sc.render.engine = 'CYCLES'
        cy = sc.cycles
        for k, v in (('device', 'CPU'), ('samples', 28), ('use_adaptive_sampling', True),
                     ('adaptive_threshold', 0.03), ('use_denoising', True), ('denoiser', 'OPENIMAGEDENOISE'),
                     ('max_bounces', 6), ('diffuse_bounces', 2), ('glossy_bounces', 3),
                     ('transmission_bounces', 4), ('transparent_max_bounces', 4), ('caustics_reflective', False),
                     ('caustics_refractive', False), ('sample_clamp_indirect', 5.0)):
            try:
                setattr(cy, k, v)
            except Exception:
                pass
        try:
            sc.render.threads_mode = 'AUTO'
        except Exception:
            pass
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    sc.render.film_transparent = False
    try:
        sc.view_settings.view_transform = 'AgX'
        sc.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        pass
    temp = []
    if sc.world is None:
        setup_world(1.0)
    lo, hi = world_bbox(objs)
    center = (lo + hi) / 2 if target is None else Vector(target)
    radius = (hi - lo).length / 2
    if ground:
        g = box('preview_ground', (center.x, center.y, -0.05), (radius * 30 + 40, radius * 30 + 40, 0.1), 'Interior')
        gm = bpy.data.materials.new('ground')
        if gm.node_tree is None:
            gm.use_nodes = True
        bs = next(n for n in gm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        bs.inputs['Base Color'].default_value = (0.32, 0.32, 0.31, 1)
        bs.inputs['Roughness'].default_value = 0.7
        g.data.materials.clear()
        g.data.materials.append(gm)
        temp.append(g)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 4.0
    sun.data.angle = radians(2.5)
    sun.rotation_euler = (radians(sun_rot[0]), radians(sun_rot[1]), radians(sun_rot[2]))
    link(sun)
    temp.append(sun)
    cam_d = bpy.data.cameras.new('cam')
    cam_d.lens = lens
    cam_d.clip_end = 10000
    cam = link(bpy.data.objects.new('cam', cam_d))
    temp.append(cam)
    sc.camera = cam
    fov = 2 * math.atan(18.0 / lens)
    aspect = res[0] / res[1]
    vf = fov if aspect >= 1 else fov
    hf = 2 * math.atan(math.tan(fov / 2)) if aspect >= 1 else 2 * math.atan(math.tan(fov / 2) * aspect)
    vf = 2 * math.atan(math.tan(fov / 2) / aspect) if aspect >= 1 else fov
    dist = radius / math.sin(min(hf, vf) / 2) * 0.92 / zoom
    dv = VIEWS[view].normalized()
    cam.location = center + dv * dist
    cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.render.render(write_still=True)
    for o in temp:
        bpy.data.objects.remove(o, do_unlink=True)


# ----------------------------------------------------------------------------- main
ASSETS = []


def asset(name, preview=None):
    def deco(fn):
        ASSETS.append((name, fn, preview or {}))
        return fn
    return deco


def car_asset(P, preview=None):
    asset(P['name'], preview)(lambda: build_car(P))


for _P in (HATCH, SEDAN, VAN, SPORT, POLICE, TAXI):
    car_asset(_P)


# ============================================================================= shared helpers (landmarks)
def rotz(p, k):
    """Rotate a point by k quarter turns around Z."""
    x, y, z = p
    for _ in range(k % 4):
        x, y = -y, x
    return (x, y, z)


class MBK(MB):
    """MB with welded vertices (dedup by rounded position)."""

    def __init__(self):
        super().__init__()
        self.cache = {}

    def vk(self, p):
        key = (round(p[0], 3), round(p[1], 3), round(p[2], 3))
        i = self.cache.get(key)
        if i is None:
            i = self.add_v(p)
            self.cache[key] = i
        return i


def grid_patch(mb, P, nu, nv, mat):
    idx = [[mb.vk(P(i / nu, j / nv)) for i in range(nu + 1)] for j in range(nv + 1)]
    for j in range(nv):
        for i in range(nu):
            q = (idx[j][i], idx[j][i + 1], idx[j + 1][i + 1], idx[j + 1][i])
            if len(set(q)) == 4:
                mb.add_f(q, mat, False)
    return idx


def wire_obj(name, mb, thick, poke=True):
    """Faces -> lattice: optional poke (X-bracing) then an applied Wireframe modifier."""
    ob = mb.obj(name, recalc=True)
    if poke:
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.poke(bm, faces=bm.faces[:])
        bm.to_mesh(ob.data)
        bm.free()
    add_mod(ob, 'WIREFRAME', thickness=thick, use_even_offset=True, use_relative_offset=False,
            use_boundary=True, use_replace=True, offset=0.0)
    apply_mods(ob)
    flat(ob)
    return ob


def mb_quadbox(mb, lo4, hi4, mat, smooth=False):
    """Hexahedron from two 4-point rings (bottom / top)."""
    a = [mb.add_v(p) for p in lo4]
    b = [mb.add_v(p) for p in hi4]
    mb.add_f(a[::-1], mat, smooth)
    mb.add_f(b, mat, smooth)
    for k in range(4):
        k2 = (k + 1) % 4
        mb.add_f((a[k], a[k2], b[k2], b[k]), mat, smooth)


def mb_box(mb, lo, hi, mat, k=0):
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    x0, x1 = min(x0, x1), max(x0, x1)
    y0, y1 = min(y0, y1), max(y0, y1)
    r = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    mb_quadbox(mb, [rotz((x, y, z0), k) for x, y in r], [rotz((x, y, z1), k) for x, y in r], mat)


def square_loft(mb, pts, half, mat):
    """Axis-aligned square girder through a list of centre points."""
    rings = []
    for p, h in zip(pts, half):
        rings.append([mb.add_v((p[0] + dx * h, p[1] + dy * h, p[2]))
                      for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    for a, b in zip(rings[:-1], rings[1:]):
        for k in range(4):
            k2 = (k + 1) % 4
            mb.add_f((a[k], a[k2], b[k2], b[k]), mat, False)
    mb.add_f(rings[0][::-1], mat, False)
    mb.add_f(rings[-1], mat, False)


def zlin(z0, z1, n):
    return [z0 + (z1 - z0) * j / n for j in range(n + 1)]


# ============================================================================= EIFFEL TOWER
EZ1, EZ2, EZ3 = 57.0, 115.0, 276.0
EM = 'EiffelMetal'


def eif_w(z):
    """Outer half-width: concave exponential profile, 62.5 m at the ground (125 m footprint)."""
    return 4.5 + 58.0 * exp(-z / 88.8)


def eif_o(z):
    """Half-width of the gap between the legs; 0 where the four legs merge (2nd level)."""
    return 37.5 * max(0.0, 1.0 - z / EZ2) ** 1.3


def arcade_band(mb, W, zb, zs, zt, nb, k, na=6):
    """Row of small arches (platform frieze) in the plane y=-W, rotated by k quarter turns."""
    bw = 2 * W / nb
    r = bw / 2
    P = lambda x, z: mb.vk(rotz((x, -W, z), k))
    for i in range(nb):
        x0 = -W + i * bw
        x1 = x0 + bw
        xc = 0.5 * (x0 + x1)
        arc = [P(xc + r * cos(pi * j / na), zs + r * sin(pi * j / na)) for j in range(na + 1)]  # x1 -> x0
        mb.add_f([P(x0, zb), P(x1, zb)] + arc, EM, False)
        mb.add_f(arc[::-1] + [P(x1, zt), P(x0, zt)], EM, False)


def build_eiffel():
    lat = MBK()   # X-braced lattice (poked, thick wire)
    arc = MBK()   # frieze arcades (wire, not poked)
    fine = MBK()  # railings, pavilion and cabin mullions (thin wire)
    sol = MB()    # solid girders, slabs, cornices
    tubes = []

    # ---- four legs (ground -> 2nd level): lattice boxes with solid corner girders
    for sx in (-1, 1):
        for sy in (-1, 1):
            def C(kind, z, sx=sx, sy=sy):
                w, o = eif_w(z), eif_o(z)
                return {'out': (sx * w, sy * w), 'a': (sx * w, sy * o), 'b': (sx * o, sy * w),
                        'in': (sx * o, sy * o)}[kind]
            for k0, k1 in (('a', 'out'), ('out', 'b'), ('b', 'in'), ('in', 'a')):
                def P(u, v, k0=k0, k1=k1, C=C):
                    z = EZ2 * v
                    p0, p1 = C(k0, z), C(k1, z)
                    return (p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u, z)
                grid_patch(lat, P, 4, 22, EM)
            zs = zlin(0.0, EZ2, 26)
            for kind in ('out', 'a', 'b', 'in'):
                zz = zs if kind != 'in' else zlin(0.0, 96.0, 22)
                h0 = 1.6 if kind == 'out' else 1.25
                square_loft(sol, [C(kind, z) + (z,) for z in zz], [h0 - 0.55 * z / EZ2 for z in zz], EM)
                c = C(kind, 0.0)
                mb_box(sol, (c[0] - 2.6, c[1] - 2.6, 0.0), (c[0] + 2.6, c[1] + 2.6, 1.6), EM)   # masonry pier

    # ---- single tapering shaft (2nd level -> top)
    for k in range(4):
        def P(u, v, k=k):
            z = EZ2 + (EZ3 - EZ2) * v
            w = eif_w(z)
            return rotz((-w + 2 * w * u, -w, z), k)
        grid_patch(lat, P, 4, 30, EM)
    zs = zlin(EZ2, EZ3 + 1.0, 24)
    for sx in (-1, 1):
        for sy in (-1, 1):
            square_loft(sol, [(sx * eif_w(z), sy * eif_w(z), z) for z in zs],
                        [1.05 - 0.55 * (z - EZ2) / (EZ3 - EZ2) for z in zs], EM)
    mb_box(sol, (-1.7, -1.7, EZ2), (1.7, 1.7, EZ3), EM)  # lift column inside the shaft

    # ---- decorative arches between the legs, under the 1st platform
    z0, rx, rz, d, n = 7.0, 33.5, 40.0, 3.2, 28
    for k in range(4):
        inner, outer = [], []
        for i in range(n + 1):
            th = pi * i / n
            xi, zi = rx * cos(th), z0 + rz * sin(th)
            xo, zo = (rx + d) * cos(th), z0 + (rz + d) * sin(th)
            inner.append(rotz((xi, -eif_w(zi) - 0.3, zi), k))
            outer.append(rotz((xo, -eif_w(zo) - 0.3, zo), k))
        for i in range(n):
            lat.add_f((lat.vk(inner[i]), lat.vk(inner[i + 1]), lat.vk(outer[i + 1]), lat.vk(outer[i])), EM, False)
        tubes.append(tube_path('arch_i', inner, 0.75, 4, EM))
        tubes.append(tube_path('arch_o', outer, 0.55, 4, EM))

    # ---- platforms: slab, arcade frieze, cornice, railing
    def platform(z, W, H, fz, nb, rail_nu, hole=True):
        for k in range(4):
            mb_box(sol, (-W, -W, z - 0.6), (W, -H if hole else 0.0, z + 0.4), EM, k)
            arcade_band(arc, W, z - fz, z - fz * 0.55, z - 0.7, nb, k)
            mb_box(sol, (-W - 0.7, -W - 0.7, z - 0.7), (W + 0.7, -W + 0.4, z + 0.5), EM, k)   # cornice
            mb_box(sol, (-W - 0.25, -W - 0.25, z - fz - 0.5), (W + 0.25, -W + 0.4, z - fz), EM, k)
            def R(u, v, k=k):
                return rotz((-W + 2 * W * u, -W + 0.15, z + 0.5 + 1.3 * v), k)
            grid_patch(fine, R, rail_nu, 1, EM)
            mb_box(sol, (-W, -W, z + 1.8), (W, -W + 0.3, z + 2.05), EM, k)                 # hand rail

    W1, H1 = eif_w(EZ1) + 1.6, 15.0
    platform(EZ1, W1, H1, 7.0, 24, 48)
    for k in range(4):
        def Pi(u, v, k=k):   # girder band around the central opening
            return rotz((-H1 + 2 * H1 * u, -H1, EZ1 - 6.0 + 6.0 * v), k)
        grid_patch(lat, Pi, 6, 1, EM)
        L, y0, y1 = 12.0, -W1 + 3.0, -W1 + 10.0   # glazed pavilion between two legs
        mb_box(sol, (-L - 0.3, y0 - 0.3, EZ1 + 4.6), (L + 0.3, y1 + 0.3, EZ1 + 5.3), EM, k)
        for (a0, a1, b0, b1) in ((-L, L, y0, y0), (-L, L, y1, y1), (-L, -L, y0, y1), (L, L, y0, y1)):
            def Q(u, v, a0=a0, a1=a1, b0=b0, b1=b1, k=k):
                return rotz((a0 + (a1 - a0) * u, b0 + (b1 - b0) * u, EZ1 + 0.4 + 4.2 * v), k)
            grid_patch(fine, Q, max(2, int(abs(a1 - a0 + b1 - b0) / 2.2)), 2, EM)

    W2 = eif_w(EZ2) + 4.0
    platform(EZ2, W2, 0.0, 5.0, 16, 36, hole=False)
    W3 = eif_w(EZ3) + 2.2
    platform(EZ3, W3, 0.0, 3.2, 8, 16, hole=False)

    # ---- top: glazed cabin, upper level, campanile ribs, lantern, antenna
    c = W3 - 1.6
    for k in range(4):
        mb_box(sol, (-c, -c, EZ3 + 0.4), (c, -c + 0.4, EZ3 + 1.6), EM, k)
        def Wd(u, v, k=k):
            return rotz((-c + 2 * c * u, -c + 0.2, EZ3 + 1.6 + 3.2 * v), k)
        grid_patch(fine, Wd, 10, 2, EM)
    mb_box(sol, (-c - 0.6, -c - 0.6, EZ3 + 4.8), (c + 0.6, c + 0.6, EZ3 + 5.6), EM)
    c2 = c - 2.2
    mb_box(sol, (-c2, -c2, EZ3 + 5.6), (c2, c2, EZ3 + 8.6), EM)
    mb_box(sol, (-c2 - 0.5, -c2 - 0.5, EZ3 + 8.6), (c2 + 0.5, c2 + 0.5, EZ3 + 9.2), EM)
    zt = EZ3 + 9.2
    for sx in (-1, 1):
        for sy in (-1, 1):
            pts = []
            for i in range(9):
                t = i / 8
                rr = c2 * (1 - sin(t * pi / 2)) + 0.9 * sin(t * pi / 2)
                pts.append((sx * rr, sy * rr, zt + 10.5 * (1 - cos(t * pi / 2)) + 0.6 * t))
            tubes.append(tube_path('camp', pts, 0.32, 6, EM))
    zl = zt + 11.0
    tubes.append(cyl('lant_base', (0, 0, zl - 0.6), (0, 0, zl), 2.6, 16, EM, smooth=False))
    tubes.append(cyl('lantern', (0, 0, zl), (0, 0, zl + 4.0), 1.7, 16, EM, smooth=False))
    tubes.append(cyl('lant_cap', (0, 0, zl + 4.0), (0, 0, zl + 4.8), 2.1, 16, EM, r1=1.0, smooth=False))
    za = zl + 4.8
    tubes.append(cyl('ant1', (0, 0, za), (0, 0, za + 8.0), 0.85, 10, EM, r1=0.7))
    tubes.append(cyl('ant_r', (0, 0, za + 8.0), (0, 0, za + 8.5), 1.1, 10, EM, smooth=False))
    tubes.append(cyl('ant2', (0, 0, za + 8.5), (0, 0, za + 16.5), 0.55, 10, EM, r1=0.42))
    tubes.append(cyl('ant3', (0, 0, za + 16.5), (0, 0, za + 24.0), 0.30, 8, EM, r1=0.12))
    top = za + 24.0

    obs = [wire_obj('lat', lat, 0.62), wire_obj('arc', arc, 0.42, poke=False),
           wire_obj('fine', fine, 0.16, poke=False), sol.obj('sol')] + tubes
    ob = join(obs, 'EiffelTower')
    return [ob, empty('Beacon', (0, 0, top), 4.0)]


# ============================================================================= ARC DE TRIOMPHE
ST = 'Stone'


def arc_block(mb, axis, ch, cz, r0, r1, th0, th1, a0, a1, n, mat=ST):
    """Annular sector (r0..r1, th0..th1) around a horizontal axis ('x' or 'y'), extruded a0..a1."""
    def P(th, r, a):
        h, z = ch + r * cos(th), cz + r * sin(th)
        return (h, a, z) if axis == 'y' else (a, h, z)
    rings = []
    for i in range(n + 1):
        th = th0 + (th1 - th0) * i / n
        rings.append([mb.add_v(P(th, r, a)) for r, a in ((r0, a0), (r1, a0), (r1, a1), (r0, a1))])
    for a, b in zip(rings[:-1], rings[1:]):
        for k in range(4):
            k2 = (k + 1) % 4
            mb.add_f((a[k], a[k2], b[k2], b[k]), mat, False)
    mb.add_f(rings[0][::-1], mat, False)
    mb.add_f(rings[-1], mat, False)


def fbm(x, y, seed):
    s, a, f = 0.0, 1.0, 1.0
    for _ in range(3):
        s += a * noise.noise(Vector((x * f + seed * 7.13, y * f - seed * 3.71, seed * 1.37 + f)))
        a *= 0.5
        f *= 2.03
    return s


def relief(mb, base, t, nrm, w, h, nu, nv, amp, d0, seed, fu=0.9, fv=0.45, mat=ST, blob=False, up=(0, 0, 1)):
    """Sculpted relief: a noisy height field standing out of a facade.
    base = bottom-centre point on the facade, t = facade tangent (width), up = facade direction (height)."""
    base, t, nrm, up = Vector(base), Vector(t).normalized(), Vector(nrm).normalized(), Vector(up).normalized()
    grid = []
    for j in range(nv + 1):
        row = []
        for i in range(nu + 1):
            u, v = (i / nu - 0.5) * w, j / nv * h
            eu, ev = 1 - abs(2 * i / nu - 1), 1 - abs(2 * j / nv - 1)
            m = min(1.0, 3.0 * min(eu, ev))
            if blob:
                m *= max(0.0, 1.0 - ((2 * i / nu - 1) ** 2) * 0.6 - max(0.0, (j / nv - 0.65)) * 1.4) ** 0.5
            hh = d0 + amp * m * (0.55 + 0.45 * fbm(u * fu, v * fv, seed)) * \
                (0.75 + 0.25 * abs(noise.noise(Vector((u * 2.1, v * 0.7, seed)))))
            row.append(mb.add_v(base + t * u + up * v + nrm * max(d0, hh)))
        grid.append(row)
    for j in range(nv):
        for i in range(nu):
            mb.add_f((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]), mat, True)
    border = [grid[0][i] for i in range(nu + 1)] + [grid[j][nu] for j in range(1, nv + 1)] + \
             [grid[nv][i] for i in range(nu - 1, -1, -1)] + [grid[j][0] for j in range(nv - 1, 0, -1)]
    back = []
    for vi in border:
        p = Vector(mb.v[vi])
        back.append(mb.add_v(p - nrm * ((p - base).dot(nrm) + 0.05)))
    for i in range(len(border)):
        i2 = (i + 1) % len(border)
        mb.add_f((border[i2], border[i], back[i], back[i2]), mat, False)


def ell(c, radii, F=None, us=10, vs=7):
    """Stone ellipsoid; F = 3x3 frame (columns = local axes) applied before translation."""
    ob = sphere('e', (0, 0, 0), 1.0, ST, us, vs, radii)
    M = Matrix.Translation(Vector(c))
    if F is not None:
        M = M @ F.to_4x4()
    ob.data.transform(M)
    return ob


class Sculpt:
    """Stylised figure sculpture in a local frame: u = along the facade, v = up, w = out of the facade."""

    def __init__(self, parts, pm, o, tu, tv, tw, k=1.35):
        self.parts, self.pm, self.k = parts, pm, k   # k: bulk factor (sculpted figures are stocky)
        self.o, self.tu, self.tv, self.tw = Vector(o), Vector(tu), Vector(tv), Vector(tw)
        self.F = Matrix((self.tu, self.tv, self.tw)).transposed()

    def P(self, u, v, w):
        return self.o + self.tu * u + self.tv * v + self.tw * w

    def E(self, u, v, w, a, b, c, us=10, vs=7):
        k = self.k
        self.parts.append(ell(self.P(u, v, w), (a * k, b * (0.5 + 0.5 * k), c * k), self.F, us, vs))

    def T(self, pts, r):
        self.parts.append(tube_path('limb', [self.P(*p) for p in pts], r * self.k, 6, ST))

    def plate(self, pts, w0, th):
        a = [self.pm.add_v(self.P(u, v, w0)) for u, v in pts]
        b = [self.pm.add_v(self.P(u, v, w0 + th)) for u, v in pts]
        self.pm.add_f(a, ST, False)
        self.pm.add_f(b[::-1], ST, False)
        for k in range(len(a)):
            k2 = (k + 1) % len(a)
            self.pm.add_f((a[k], a[k2], b[k2], b[k]), ST, False)

    def group(self):
        """Pedestal group (after 'La Marseillaise'): striding hero, kneeling youth, elder, child, winged Genius."""
        E, T = self.E, self.T
        # hero, sword raised
        E(0.0, 4.4, 1.3, 0.62, 1.05, 0.45)
        E(0.0, 3.25, 1.3, 0.62, 0.5, 0.45)
        E(0.05, 5.85, 1.35, 0.3, 0.36, 0.3)
        E(-0.6, 4.8, 0.7, 1.1, 1.4, 0.35)                                  # cloak
        T([(-0.3, 3.0, 1.3), (-0.9, 1.7, 1.5), (-1.3, 0.25, 1.5)], 0.26)
        T([(0.3, 3.0, 1.3), (0.8, 1.6, 1.9), (0.9, 0.25, 1.6)], 0.26)
        T([(0.5, 5.1, 1.3), (1.0, 6.0, 1.5), (1.3, 6.9, 1.6)], 0.18)
        T([(1.3, 6.9, 1.6), (1.6, 8.4, 1.6)], 0.06)
        T([(-0.5, 5.1, 1.3), (-1.0, 4.4, 1.6), (-1.1, 3.7, 1.9)], 0.17)
        E(-1.25, 4.0, 2.0, 0.55, 0.7, 0.12)                                # shield
        # kneeling youth
        E(-2.6, 2.4, 1.4, 0.5, 0.85, 0.4)
        E(-2.5, 3.6, 1.45, 0.27, 0.32, 0.27)
        T([(-2.6, 1.7, 1.4), (-2.0, 1.1, 2.0), (-2.1, 0.2, 2.0)], 0.24)
        T([(-2.8, 1.6, 1.3), (-3.2, 0.35, 1.3), (-3.7, 0.25, 0.9)], 0.23)
        T([(-2.3, 3.1, 1.5), (-1.8, 3.9, 1.7), (-1.5, 4.6, 1.9)], 0.15)
        # elder warrior
        E(2.7, 3.7, 1.2, 0.58, 1.0, 0.42)
        E(2.7, 2.7, 1.2, 0.55, 0.45, 0.42)
        E(2.75, 5.05, 1.25, 0.29, 0.35, 0.29)
        T([(2.5, 2.4, 1.2), (2.3, 1.2, 1.4), (2.2, 0.25, 1.4)], 0.25)
        T([(2.9, 2.4, 1.2), (3.3, 1.2, 1.1), (3.5, 0.25, 1.0)], 0.25)
        T([(2.25, 4.4, 1.3), (1.9, 3.7, 1.6), (1.7, 3.0, 1.8)], 0.16)
        T([(3.15, 4.4, 1.2), (3.5, 3.6, 1.3), (3.6, 2.9, 1.5)], 0.16)
        # child
        E(1.4, 1.5, 2.0, 0.32, 0.55, 0.28)
        E(1.45, 2.3, 2.05, 0.2, 0.23, 0.2)
        T([(1.3, 1.1, 2.0), (1.2, 0.25, 2.1)], 0.15)
        T([(1.55, 1.1, 2.0), (1.75, 0.25, 2.0)], 0.15)
        # winged Genius above, pointing the way
        E(0.3, 8.4, 1.2, 0.55, 0.95, 0.4)
        E(0.35, 9.65, 1.3, 0.28, 0.34, 0.28)
        E(0.1, 7.3, 1.0, 0.7, 0.6, 0.35)
        T([(0.2, 7.5, 1.2), (-0.3, 6.6, 1.0), (-0.6, 5.9, 0.8)], 0.2)
        T([(0.7, 8.9, 1.3), (1.5, 9.6, 1.6), (2.3, 10.2, 1.8)], 0.15)
        T([(2.3, 10.2, 1.8), (3.1, 10.9, 1.9)], 0.05)
        self.plate([(-0.1, 8.7), (-1.2, 9.3), (-2.4, 10.2), (-3.4, 11.0), (-2.7, 10.1), (-3.1, 10.0),
                    (-2.1, 9.4), (-2.6, 9.2), (-1.5, 8.8), (-1.7, 8.4), (-0.3, 8.2)], 1.0, 0.3)
        self.plate([(0.5, 9.0), (0.9, 9.9), (1.0, 10.9), (1.3, 11.4), (1.4, 10.6), (1.7, 10.8),
                    (1.5, 9.9), (1.9, 9.9), (1.2, 9.2)], 1.05, 0.25)

    def victory(self):
        """Reclining winged Fame for an arch spandrel (u runs up the arch, v outward from it)."""
        E, T = self.E, self.T
        E(0.0, 0.0, 0.35, 1.0, 0.38, 0.3)
        E(1.25, 0.15, 0.4, 0.26, 0.3, 0.24)
        T([(-0.8, 0.0, 0.3), (-1.8, -0.15, 0.25), (-2.5, -0.1, 0.2)], 0.2)
        T([(0.9, 0.2, 0.45), (1.6, 0.7, 0.6), (2.1, 0.95, 0.6)], 0.12)
        E(2.25, 1.05, 0.6, 0.25, 0.25, 0.08)                               # wreath
        self.plate([(0.3, 0.3), (-0.4, 1.3), (-1.5, 1.9), (-1.0, 1.25), (-1.8, 1.3), (-0.6, 0.5)], 0.1, 0.2)


def build_arc():
    W, D = 45.0, 22.0
    hx, hy = W / 2, D / 2
    mr = 14.62 / 2
    ms = 29.19 - mr          # main arch springing height
    sr = 8.44 / 2
    ss = 18.68 - sr          # side arch springing height
    solids = []

    def bx(lo, hi):
        return box_minmax('b', lo, hi, ST)

    def cutters(di=0.0, side=True):
        """Passage cutters; di > 0 shrinks them so mouldings also run (proud) inside the passages."""
        cs = [bx((-mr + di, -hy - 6, -1), (mr - di, hy + 6, ms)),
              cyl('c', (0, -hy - 6, ms), (0, hy + 6, ms), mr - di, 56, ST, smooth=False)]
        if side:
            cs += [bx((-hx - 6, -sr + di, -1), (hx + 6, sr - di, ss)),
                   cyl('c', (-hx - 6, 0, ss), (hx + 6, 0, ss), sr - di, 40, ST, smooth=False)]
        return cs

    def cut(ob, cs):
        for c in cs:
            add_mod(ob, 'BOOLEAN', operation='DIFFERENCE', solver='EXACT', object=c)
            apply_mods(ob)
        for c in cs:
            delete(c)
        return ob

    def ring_band(z0, z1, p, cs=None):
        ob = bx((-hx - p, -hy - p, z0), (hx + p, hy + p, z1))
        return cut(ob, cs) if cs else ob

    solids.append(cut(bx((-hx, -hy, 0.0), (hx, hy, 37.9)), cutters()))    # main mass
    solids.append(ring_band(0.0, 1.5, 0.55, cutters(0.30)))                 # socle
    solids.append(ring_band(1.5, 2.0, 0.32, cutters(0.18)))
    solids.append(ring_band(ss - 0.85, ss + 0.05, 0.28, cutters(0.20)))     # side-arch impost
    solids.append(ring_band(ms - 0.95, ms + 0.05, 0.30, cutters(0.20, False)))   # main-arch impost
    solids.append(ring_band(30.2, 30.9, 0.45))                        # architrave
    solids.append(ring_band(30.9, 35.7, 0.18))                        # frieze band
    solids.append(ring_band(35.7, 36.3, 0.55))                        # cornice
    solids.append(ring_band(36.9, 37.3, 1.05))
    solids.append(ring_band(37.3, 37.9, 1.35))
    solids.append(bx((-hx, -hy, 37.9), (hx, hy, 46.6)))               # attic
    solids.append(ring_band(37.9, 38.5, 0.25))
    solids.append(ring_band(41.4, 44.8, 0.10))                        # shield band
    solids.append(ring_band(45.8, 46.6, 0.35))                        # attic cornice
    solids.append(ring_band(46.6, 47.2, 0.65))
    solids.append(bx((-hx + 0.3, -hy + 0.3, 47.2), (hx - 0.3, hy - 0.3, 49.6)))   # blocking course
    solids.append(ring_band(49.6, 50.0, -0.15))

    mb = MB()
    # archivolts, keystones, vault coffering
    for sy in (-1, 1):
        y0 = sy * hy
        arc_block(mb, 'y', 0, ms, mr, mr + 1.15, 0, pi, y0, y0 + sy * 0.28, 36)
        arc_block(mb, 'y', 0, ms, mr + 1.15, mr + 1.45, 0, pi, y0, y0 + sy * 0.12, 36)
        mb_box(mb, (-0.8, y0, ms + mr - 0.2), (0.8, y0 + sy * 0.55, 30.2), ST)
    for sx in (-1, 1):
        x0 = sx * hx
        arc_block(mb, 'x', 0, ss, sr, sr + 0.85, 0, pi, x0, x0 + sx * 0.25, 28)
        mb_box(mb, (x0, -0.6, ss + sr - 0.15), (x0 + sx * 0.45, 0.6, ss + sr + 1.3), ST)
    nyr = 8
    for i in range(nyr + 1):
        y = -hy + 0.6 + (D - 1.2) * i / nyr
        arc_block(mb, 'y', 0, ms, mr - 0.32, mr + 0.05, 0, pi, y - 0.22, y + 0.22, 28)
    for j in range(1, 6):
        th = pi * j / 6
        arc_block(mb, 'y', 0, ms, mr - 0.25, mr + 0.05, th - 0.025, th + 0.025, -hy + 0.4, hy - 0.4, 1)
    for i in range(nyr):
        y = -hy + 0.6 + (D - 1.2) * (i + 0.5) / nyr
        for j in range(6):
            th = pi * (j + 0.5) / 6
            arc_block(mb, 'y', 0, ms, mr - 0.22, mr + 0.05, th - 0.07, th + 0.07, y - 0.5, y + 0.5, 1)
    for x in (-21.7, -10.85, 10.85, 21.7):
        arc_block(mb, 'x', 0, ss, sr - 0.25, sr + 0.05, 0, pi, x - 0.2, x + 0.2, 20)

    # modillions under the cornice, 30 shields on the attic
    sides = [(W, Vector((1, 0, 0)), Vector((0, -1, 0)), hy), (D, Vector((0, 1, 0)), Vector((1, 0, 0)), hx),
             (W, Vector((1, 0, 0)), Vector((0, 1, 0)), hy), (D, Vector((0, 1, 0)), Vector((-1, 0, 0)), hx)]
    shield = [(-0.72, 0.95), (0.72, 0.95), (0.74, 0.25), (0.62, -0.35), (0.35, -0.78), (0.0, -1.0),
              (-0.35, -0.78), (-0.62, -0.35), (-0.74, 0.25)]
    for L, t, nrm, off in sides:
        nmod = int(L / 1.15)
        for i in range(nmod + 1):
            u = -L / 2 + 0.3 + (L - 0.6) * i / nmod
            c = t * u + nrm * (off + 0.62)
            lo, hi = c - t * 0.16 - nrm * 0.1, c + t * 0.16 + nrm * 0.42
            mb_box(mb, (lo.x, lo.y, 36.3), (hi.x, hi.y, 36.9), ST)
        nsh = 10 if L == W else 5
        for i in range(nsh):
            u = -L / 2 + L * (i + 0.5) / nsh
            c = t * u + nrm * (off + 0.1) + Vector((0, 0, 43.1))
            a = [mb.add_v(c + t * x + Vector((0, 0, z))) for x, z in shield]
            b = [mb.add_v(c + t * x * 0.9 + Vector((0, 0, z * 0.9)) + nrm * 0.28) for x, z in shield]
            mb.add_f(b, ST, False)
            mb.add_f(a[::-1], ST, False)
            for k in range(len(shield)):
                k2 = (k + 1) % len(shield)
                mb.add_f((a[k], a[k2], b[k2], b[k]), ST, False)
            lo, hi = c - t * 0.22 + nrm * 0.25, c + t * 0.22 + nrm * 0.40
            mb_box(mb, (lo.x, lo.y, 43.0), (hi.x, hi.y, 43.45), ST)

    # sculpture groups on pedestals, high-relief panels, spandrel Victories, friezes
    seed = 1
    figs, pm = [], MB()
    for sy in (-1, 1):
        nrm = Vector((0, sy, 0))
        t = Vector((sy, 0, 0))
        y0 = sy * hy
        for sx in (-1, 1):
            xc = sx * (mr + (hx - mr) / 2)
            mb_box(mb, (xc - 4.6, y0, 0.0), (xc + 4.6, y0 + sy * 2.6, 4.4), ST)
            mb_box(mb, (xc - 4.9, y0, 4.0), (xc + 4.9, y0 + sy * 2.85, 4.5), ST)
            relief(mb, (xc, y0, 4.5), t, nrm, 8.4, 11.0, 12, 16, 1.5, 0.15, seed, fu=0.5, fv=0.3, blob=True)
            seed += 1
            Sculpt(figs, pm, (xc, y0, 4.5), Vector((sx, 0, 0)), Vector((0, 0, 1)), nrm).group()
            mb_box(mb, (xc - 4.8, y0, 22.6), (xc + 4.8, y0 + sy * 0.16, 29.6), ST)
            relief(mb, (xc, y0 + sy * 0.16, 23.1), t, nrm, 8.8, 6.0, 18, 10, 0.55, 0.08, seed, fu=0.9, fv=0.5)
            seed += 1
            ang = radians(36) if sx > 0 else radians(144)
            rad = Vector((cos(ang), 0, sin(ang)))
            tng = Vector((-sin(ang), 0, cos(ang))) * sx
            Sculpt(figs, pm, Vector((0, y0, ms)) + rad * (mr + 2.3), tng, rad, nrm).victory()
        relief(mb, (0, sy * (hy + 0.18), 31.2), t, nrm, W - 0.6, 4.2, 90, 6, 0.32, 0.03, seed, fu=1.6, fv=0.5)
        seed += 1
    for sx in (-1, 1):
        nrm = Vector((sx, 0, 0))
        t = Vector((0, sx, 0))
        x0 = sx * hx
        mb_box(mb, (x0, -7.6, 22.4), (x0 + sx * 0.16, 7.6, 29.6), ST)
        relief(mb, (x0 + sx * 0.16, 0, 22.9), t, nrm, 14.4, 6.2, 22, 10, 0.5, 0.08, seed, fu=0.9, fv=0.5)
        seed += 1
        for sy in (-1, 1):
            yc = sy * (sr + (hy - sr) / 2)
            mb_box(mb, (x0, yc - 2.5, 3.2), (x0 + sx * 0.12, yc + 2.5, 11.8), ST)
            relief(mb, (x0 + sx * 0.12, yc, 3.6), t, nrm, 4.2, 7.8, 8, 14, 0.4, 0.05, seed, fu=1.0, fv=0.5)
            seed += 1
        relief(mb, (sx * (hx + 0.18), 0, 31.2), t, nrm, D - 0.6, 4.2, 44, 6, 0.32, 0.03, seed, fu=1.6, fv=0.5)
        seed += 1

    deco = mb.obj('deco')
    ob = join(solids + [deco], 'ArcDeTriomphe')
    smooth_angle(ob, 30)
    fo = join(figs + [pm.obj('plates')], 'figures')
    recalc_normals(fo)
    smooth_angle(fo, 75)
    ob = join([ob, fo], 'ArcDeTriomphe')
    return [ob]


# ============================================================================= POLICE HELICOPTER
HELI_PHI = [-90, -72, -54, -38, -24, -12, -4, 4, 16, 30, 44, 56, 68, 80, 90]


def heli_ring(zb, zc, zt, hw, n):
    """28-point superellipse section: index 0 = bottom, 14 = top, right side (+X) first."""
    pts = []
    for ph in HELI_PHI + [180 - p for p in HELI_PHI[-2:0:-1]]:
        a = radians(ph)
        c, s = cos(a), sin(a)
        x = hw * math.copysign(abs(c) ** (2.0 / n), c)
        sz = math.copysign(abs(s) ** (2.0 / n), s)
        z = zc + (zt - zc) * sz if sz > 0 else zc + (zc - zb) * sz
        pts.append((x, z))
    return pts


HELI_SEC = dict(
    y=[-3.55, -3.47, -3.30, -2.95, -2.45, -1.85, -1.0, 0.0, 0.8, 1.3, 1.65, 1.95, 2.35, 2.9, 3.8, 4.7, 5.5, 5.95, 6.05],
    zb=[1.00, 0.86, 0.74, 0.66, 0.62, 0.60, 0.60, 0.60, 0.62, 0.70, 0.86, 1.10, 1.45, 1.62, 1.70, 1.77, 1.83, 1.88, 1.96],
    zc=[1.04, 1.08, 1.12, 1.16, 1.20, 1.22, 1.22, 1.22, 1.22, 1.25, 1.32, 1.48, 1.72, 1.82, 1.87, 1.91, 1.95, 1.98, 1.99],
    zt=[1.10, 1.40, 1.74, 2.04, 2.30, 2.44, 2.50, 2.52, 2.50, 2.42, 2.30, 2.16, 2.02, 2.02, 2.04, 2.06, 2.08, 2.08, 2.03],
    hw=[0.05, 0.36, 0.57, 0.73, 0.83, 0.87, 0.88, 0.88, 0.87, 0.81, 0.69, 0.51, 0.33, 0.25, 0.215, 0.185, 0.16, 0.14, 0.05],
    n=[2.2, 2.2, 2.3, 2.5, 2.6, 2.7, 2.7, 2.7, 2.7, 2.6, 2.5, 2.4, 2.2, 2.1, 2.0, 2.0, 2.0, 2.0, 2.0],
)


def heli_face_mat(y, k):
    """k = band index on one side (0 = belly ... 13 = roof)."""
    if y < -1.97:
        if k >= 6:
            return 'Glass'                      # bubble canopy
        if 1 <= k <= 2 and -3.3 < y < -2.4:
            return 'Glass'                      # chin windows
        return 'LiveryWhite' if 3 <= k <= 4 else 'Paint'
    if -1.97 <= y < -1.92 or -0.30 <= y < -0.26 or 1.26 <= y < 1.30:
        return 'Plastic' if 2 <= k <= 11 else 'Paint'   # door seams
    if 7 <= k <= 10 and (-1.82 <= y < -0.42 or -0.14 <= y < 1.12):
        return 'Glass'                          # door windows
    if 3 <= k <= 4 and y < 2.4:
        return 'LiveryWhite'                    # cabin stripe
    return 'Paint'


def loft_rings(mb, rings, mat_fn, smooth=True, caps=True):
    N = len(rings[0])
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(N):
            k2 = (k + 1) % N
            mb.add_f((a[k], a[k2], b[k2], b[k]), mat_fn(i, k), smooth)
    if caps:
        mb.add_f(rings[0], mat_fn(0, 0), smooth)
        mb.add_f(rings[-1][::-1], mat_fn(len(rings) - 2, 0), smooth)


def aero(mb, lo, hi, mat):
    a = [mb.add_v(p) for p in lo]
    b = [mb.add_v(p) for p in hi]
    mb.add_f(a[::-1], mat, False)
    mb.add_f(b, mat, False)
    for k in range(len(a)):
        k2 = (k + 1) % len(a)
        mb.add_f((a[k], a[k2], b[k2], b[k]), mat, True)


def foil(c0, chord, th, plane):
    """Airfoil outline: chord along +Y; thickness along X (plane 'x', vertical surface) or Z ('h')."""
    prof = [(0, 0), (0.15, 0.5), (0.45, 0.45), (1.0, 0.04), (1.0, -0.04), (0.45, -0.45), (0.15, -0.5)]
    if plane == 'x':
        return [(c0[0] + v * th, c0[1] + u * chord, c0[2]) for u, v in prof]
    return [(c0[0], c0[1] + u * chord, c0[2] + v * th) for u, v in prof]


def place_handle(surf, origin, d):
    h = surf.hit(origin, d, 3.0)
    if h[0] is None:
        return None
    return box('handle', h[0] + h[1] * 0.012, (0.02, 0.14, 0.03), 'Chrome', bevel=0.008, seg=1)


def build_heli():
    MAT_OVERRIDE['Paint'] = dict(color=(0.018, 0.04, 0.11))   # police navy (engine may recolor)
    S = HELI_SEC
    f = {k: pchip(list(zip(S['y'], S[k]))) for k in ('zb', 'zc', 'zt', 'hw', 'n')}
    ys = sorted(set([round(v, 3) for v in S['y']] +
                    [-1.97, -1.92, -1.82, -0.42, -0.30, -0.26, -0.14, 1.12, 1.26, 1.30, -3.3, -2.4, 2.4] +
                    [round(-3.55 + 0.12 * i, 3) for i in range(1, 80) if -3.55 + 0.12 * i < 6.0]))
    ys2 = [ys[0]]
    for y in ys[1:]:
        if y - ys2[-1] > 0.015:
            ys2.append(y)
    ys = ys2
    mb = MB()
    rings = []
    for y in ys:
        pts = heli_ring(f['zb'](y), f['zc'](y), f['zt'](y), max(0.02, f['hw'](y)), f['n'](y))
        rings.append([mb.add_v((x, y, z)) for x, z in pts])
    loft_rings(mb, rings, lambda i, k: heli_face_mat(0.5 * (ys[i] + ys[i + 1]), k if k < 14 else 27 - k))
    fus = mb.obj('fuselage')
    smooth_angle(fus, 50)
    parts = [fus]

    # engine cowling (closed loft sunk into the roof), exhausts, intakes, mast
    cw = MB()
    crs = []
    for y, zt, hw in ((-1.05, 2.52, 0.24), (-0.8, 2.74, 0.48), (-0.3, 2.86, 0.57), (0.5, 2.88, 0.58),
                      (1.3, 2.80, 0.52), (1.8, 2.66, 0.40), (2.15, 2.40, 0.16)):
        zc = f['zt'](y) - 0.02
        crs.append([cw.add_v((x, y, z)) for x, z in heli_ring(zc - 0.3, zc, max(zt, zc + 0.12), hw, 3.0)])
    loft_rings(cw, crs, lambda i, k: 'Paint')
    cowl = cw.obj('cowl')
    smooth_angle(cowl, 50)
    parts.append(cowl)
    for sx in (-1, 1):
        parts.append(cyl('exh', (sx * 0.32, 1.55, 2.62), (sx * 0.42, 2.05, 2.78), 0.11, 10, 'Interior'))
        parts.append(box('intake', (sx * 0.58, -0.35, 2.68), (0.08, 0.55, 0.14), 'Plastic', bevel=0.02, seg=2))
    parts.append(cyl('mast', (0, 0, 2.80), (0, 0, 3.18), 0.16, 12, 'Plastic', r1=0.12))
    parts.append(sphere('beacon_red', (0, 1.25, 2.86), 0.06, 'Taillight', 10, 6))

    # skids and cross tubes
    for sx in (-1, 1):
        x = sx * 1.08
        sk = [(x, -2.45, 0.30), (x, -2.32, 0.15), (x, -2.12, 0.065), (x, -1.8, 0.045)] + \
             [(x, y, 0.045) for y in (-1.0, 0.0, 1.0, 1.7)] + [(x, 1.95, 0.07)]
        parts.append(tube_path('skid', sk, 0.045, 10, 'Plastic'))
    for y in (-1.25, 0.95):
        ct = [(-1.08, y, 0.06), (-1.05, y, 0.32), (-0.92, y, 0.52), (-0.62, y, 0.62), (0.0, y, 0.64),
              (0.62, y, 0.62), (0.92, y, 0.52), (1.05, y, 0.32), (1.08, y, 0.06)]
        parts.append(tube_path('xtube', ct, 0.04, 8, 'Plastic'))

    # tail: horizontal stabiliser + end plates, swept fin, ventral fin, gearbox, nav lights
    hs = MB()
    for sx in (-1, 1):
        root = foil((0.0, 4.55, 1.88), 0.55, 0.08, 'h')
        tip = foil((0.0, 4.62, 1.88), 0.48, 0.06, 'h')
        aero(hs, [(sx * 0.10, p[1], p[2]) for p in root], [(sx * 1.12, p[1], p[2]) for p in tip], 'Paint')
        aero(hs, foil((sx * 1.15, 4.50, 1.55), 0.62, 0.05, 'x'), foil((sx * 1.15, 4.60, 2.22), 0.50, 0.045, 'x'),
             'Paint')
    aero(hs, foil((0, 5.25, 2.0), 0.85, 0.12, 'x'), foil((0, 5.95, 3.02), 0.45, 0.07, 'x'), 'Paint')
    aero(hs, foil((0, 5.70, 1.45), 0.30, 0.06, 'x'), foil((0, 5.45, 1.95), 0.55, 0.08, 'x'), 'Paint')
    tail = hs.obj('tail')
    smooth_angle(tail, 40)
    parts.append(tail)
    parts.append(cyl('tr_gear', (0.0, 5.98, 2.42), (-0.17, 5.98, 2.42), 0.08, 10, 'Plastic'))
    parts.append(sphere('nav_tail', (0, 6.40, 3.02), 0.045, 'Headlight', 8, 6))
    for sx, m in ((-1, 'Taillight'), (1, 'Headlight')):
        parts.append(sphere('nav', (sx * 1.15, 4.75, 2.25), 0.04, m, 8, 6))

    # searchlight under the nose, FLIR ball, antennas, door handles, POLICE lettering
    sl = Vector((0.0, -2.95, 0.44))
    parts.append(cyl('sl_pylon', (0, -2.95, 0.68), (0, -2.95, 0.52), 0.05, 8, 'Plastic'))
    parts.append(cyl('sl_body', sl + Vector((0, 0.22, 0)), sl + Vector((0, -0.12, 0)), 0.15, 16, 'Plastic', r1=0.17))
    parts.append(cyl('sl_lens', sl + Vector((0, -0.12, 0)), sl + Vector((0, -0.14, 0)), 0.15, 16, 'Headlight'))
    parts.append(sphere('flir', (0.0, -1.9, 0.50), 0.16, 'Plastic', 14, 10))
    parts.append(box('flir_win', (0.0, -2.05, 0.50), (0.12, 0.04, 0.1), 'Glass'))
    parts.append(cyl('ant', (0, 0.9, 0.62), (0, 1.05, 0.30), 0.012, 6, 'Plastic', smooth=False))
    parts.append(box('ant2', (0, 2.6, 2.06), (0.02, 0.30, 0.12), 'Plastic'))
    surf = Surf(fus)
    for sx in (-1, 1):
        for yh in (-0.62, 0.95):
            parts.append(place_handle(surf, (sx * 1.2, yh, 1.36), (-sx, 0, 0)))
        parts.append(text_decal('txt', surf, 'POLICE', 0.19, (sx * 0.6, 3.55, 1.86), (-sx, 0, 0), 'LiveryWhite',
                                offset=0.008, thick=0.0, res=2, accept=('Paint',), subdiv=2))
    parts.append(text_decal('txt', surf, 'POLICE', 0.42, (0.0, -0.3, -0.5), (0, 0, 1), 'LiveryWhite',
                            up=(1, 0, 0), offset=0.006, thick=0.0, res=2, accept=('Paint',)))
    body = join([p for p in parts if p is not None], 'Body')

    # main rotor: origin at the hub, spins about Z
    hub = Vector((0, 0, 3.26))
    rp = [cyl('hub', hub + Vector((0, 0, -0.08)), hub + Vector((0, 0, 0.08)), 0.30, 16, 'Plastic', smooth=False),
          sphere('cap', hub + Vector((0, 0, 0.08)), 0.16, 'Chrome', 14, 8, (1, 1, 0.6))]
    bl = MB()
    prof = [(0.0, 0.0), (0.12, 0.5), (0.4, 0.45), (1.0, 0.05), (1.0, -0.05), (0.4, -0.35), (0.12, -0.4)]
    for i in range(4):
        a = pi / 4 + i * pi / 2
        rd, tg = Vector((cos(a), sin(a), 0)), Vector((-sin(a), cos(a), 0))
        rp.append(box('grip', hub + rd * 0.42, (0.5, 0.16, 0.10), 'Plastic', rot=Matrix.Rotation(a, 4, 'Z')))
        secs = []
        for r, ch, th, dz in ((0.55, 0.30, 0.05, 0.0), (1.2, 0.31, 0.04, -0.01), (4.6, 0.29, 0.03, -0.06),
                              (5.05, 0.27, 0.025, -0.075), (5.2, 0.12, 0.02, -0.08)):
            sw = 0.0 if r < 5.0 else (r - 5.0) * 0.6
            secs.append([bl.add_v(hub + rd * r + tg * (0.12 - u * ch - sw) + Vector((0, 0, dz + v * th)))
                         for u, v in prof])
        loft_rings(bl, secs, lambda i, k: 'Plastic')
    blades = bl.obj('blades')
    smooth_angle(blades, 35)
    rp.append(blades)
    rotor = join(rp, 'Rotor')
    set_origin(rotor, hub)

    # tail rotor: origin at the hub (left of the fin), spins about X
    th_ = Vector((-0.22, 5.98, 2.42))
    tp = [cyl('thub', th_ + Vector((0.05, 0, 0)), th_ + Vector((-0.06, 0, 0)), 0.07, 10, 'Plastic')]
    tb = MB()
    tprof = [(0.0, 0.0), (0.2, 0.5), (1.0, 0.05), (1.0, -0.05), (0.2, -0.5)]
    for i in range(2):
        a = i * pi + 0.35
        rd, tg = Vector((0, cos(a), sin(a))), Vector((0, -sin(a), cos(a)))
        secs = [[tb.add_v(th_ + rd * r + tg * (0.06 - u * ch) + Vector((v * tk, 0, 0))) for u, v in tprof]
                for r, ch, tk in ((0.08, 0.15, 0.03), (0.85, 0.13, 0.02))]
        loft_rings(tb, secs, lambda i, k: 'Plastic', smooth=False)
    tp.append(tb.obj('tblades'))
    trotor = join(tp, 'TailRotor')
    set_origin(trotor, th_)

    objs = [body, rotor, trotor, empty('Searchlight', sl + Vector((0, -0.15, 0)), 0.3)]
    k = 1.1   # modelled at EC135-like proportions, scaled to ~11 m fuselage / ~12 m overall
    for o in objs:
        if o.type == 'MESH':
            o.data.transform(Matrix.Scale(k, 4))
        o.location = o.location * k
    return objs


asset('eiffel', preview={'main': dict(view='low', res=(900, 1280), zoom=1.2)})(build_eiffel)
asset('arc', preview={'main': dict(view='fl', zoom=1.12)})(build_arc)
asset('helicopter', preview={'main': dict(view='fl', zoom=1.3)})(build_heli)


REPORT = []


def main():
    t_all = time.time()
    for name, fn, pv in ASSETS:
        if ONLY and name not in ONLY:
            continue
        t0 = time.time()
        reset_scene()
        MAT_OVERRIDE.clear()
        objs = fn()
        path = export_glb(name, objs)
        lo, hi = world_bbox(objs)
        size = hi - lo
        tris = mesh_tris(objs)
        mats = sorted({m.name for o in objs if o.type == 'MESH' for m in o.data.materials if m})
        names = [o.name for o in objs]
        line = ('%s: %d KB, bbox glTF (x,y,z) = %.2f x %.2f x %.2f m, %d tris\n    objects: %s\n    materials: %s'
                % (name + '.glb', os.path.getsize(path) // 1024, size.x, size.z, size.y, tris,
                   ', '.join(names), ', '.join(mats)))
        REPORT.append(line)
        print('[asset] ' + line)
        print('    per-object tris: ' + ', '.join('%s=%d' % (o.name, mesh_tris([o])) for o in objs if o.type == 'MESH'))
        if not NO_PREVIEW:
            render_preview(name, objs, os.path.join(PREVIEW_DIR, name + '.png'), **pv.get('main', {}))
            if EXTRA_DIR:
                for v, kw in pv.get('extra', [('rr', {}), ('side', {}), ('front', {})]):
                    k = dict(pv.get('main', {}))
                    k.update(kw)
                    k['view'] = v
                    render_preview(name, objs, os.path.join(EXTRA_DIR, '%s_%s.png' % (name, v)), **k)
        print('[asset] %s done in %.1fs' % (name, time.time() - t0))
    print('\n===== REPORT =====')
    for line in REPORT:
        print(line)
    print('total %.1fs' % (time.time() - t_all))


try:
    main()
except Exception:
    import traceback
    traceback.print_exc()
    sys.stdout.flush()
    os._exit(1)
