"""Build the public Pudong waterfront. Run: blender -b -t 4 --python build_exterior.py"""
from collections import defaultdict
from math import cos, sin, pi, tau
from pathlib import Path
from random import Random

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / 'src/client/assets/models/exterior-bund.glb'
PREVIEW = Path(__file__).resolve().parent / 'previews/exterior-bund.png'
MODEL.parent.mkdir(parents=True, exist_ok=True)
PREVIEW.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
rng = Random(1932)
sea = -1.55


def finish(name, color, glow, strength=1, metal=.22, rough=.39):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    material.use_backface_culling = True
    pbr = material.node_tree.nodes.get('Principled BSDF').inputs
    pbr['Base Color'].default_value = (*color, 1)
    pbr['Metallic'].default_value = metal
    pbr['Roughness'].default_value = rough
    pbr['Emission Color'].default_value = (*glow, 1)
    pbr['Emission Strength'].default_value = strength
    return material


# Facade fills stay legible outside the reach of the card-room lights.
navy = finish('Ink curtain wall', (.018, .039, .088), (.004, .009, .026))
blue = finish('Prussian blue glass', (.026, .10, .19), (.009, .027, .061))
teal = finish('Celadon mirror', (.035, .135, .16), (.01, .044, .065))
slate = finish('Hazy distance', (.058, .068, .14), (.019, .024, .053))
stone = finish('Limestone', (.38, .22, .135), (.088, .045, .028))
bronze = finish('Patinated brass', (.29, .145, .057), (.042, .019, .012), metal=.66)
silver = finish('Brushed steel', (.35, .45, .55), (.062, .096, .15), metal=.7)
berry = finish('Ruby glass', (.4, .025, .095), (.27, .014, .072), metal=.45)
rose = finish('Pearl lattice', (.8, .11, .28), (1, .042, .24), 1.75)
red = finish('Aviation lights', (.88, .035, .025), (1, .025, .012), 3)
ice = finish('Ice neon', (.34, .69, .84), (.18, .72, 1), 1.52)
azure = finish('Indigo LED', (.12, .26, .65), (.05, .22, .94), 1.24)
gold = finish('Lanterns', (.85, .52, .25), (1, .48, .12), 1.8)
ivory = finish('Satin white', (.91, .84, .73), (1, .82, .62), 1.55)
warm = finish('Amber offices', (.54, .3, .105), (.56, .265, .093))
cool = finish('Blue offices', (.13, .29, .52), (.115, .325, .57))
dim = finish('Night offices', (.107, .165, .25), (.038, .089, .165))

# Batch by finish, not by building or window. Coordinates in each local frame
# are (along quay, away from the viewer, height above the river).
batches = defaultdict(lambda: ([], []))


class Block:
    def __init__(self, angle, radius, yaw=0):
        self.origin = Vector((radius * sin(angle), radius * cos(angle) - 8, sea))
        self.right = Vector((cos(angle + yaw), -sin(angle + yaw), 0))
        self.back = Vector((sin(angle + yaw), cos(angle + yaw), 0))

    def face(self, mat, *points):
        verts, faces = batches[mat]
        faces.append(tuple(range(len(verts), len(verts) + len(points))))
        for x, y, z in points:
            v = self.origin + self.right * x + self.back * y
            verts.append((v.x, v.y, v.z + z))

    def loft(self, mat, lo, hi, caps=True):
        for i in range(len(lo)):
            self.face(mat, lo[i-1], lo[i], hi[i], hi[i-1])
        if caps:
            self.face(mat, *reversed(lo))
            self.face(mat, *hi)

    def box(self, mat, x, y, z, w, d, h, taper=1):
        def rect(k, level):
            return [(x + a*w*k, y + b*d*k, level) for a, b in
                    [(-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5)]]
        self.loft(mat, rect(1, z), rect(taper, z+h))

    def pane(self, mat, x, y, z, w, h):
        l, r = x - w/2, x + w/2
        self.face(mat, (l, y, z), (r, y, z), (r, y, z+h), (l, y, z+h))

    def rod(self, mat, p, q, r, n=6, top=None):
        axis = (Vector(q) - Vector(p)).normalized()
        i = axis.orthogonal().normalized()
        j = axis.cross(i)
        ring = [i*cos(t*tau/n) + j*sin(t*tau/n) for t in range(n)]
        self.loft(mat, [Vector(p)+v*r for v in ring],
                  [Vector(q)+v*(r if top is None else top) for v in ring])

    def drum(self, mat, z, r, h, n=16, top=None):
        self.rod(mat, (0, 0, z), (0, 0, z+h), r, n, top)

    def windows(self, w, d, z, h, palette, cols, rows, ratio=.57):
        dx, dz = w/cols, h/rows
        for k in range(rows):
            # Some tenancies span several bays; some entire floors stay dark.
            mood = rng.choice(palette)
            fill = ratio * rng.uniform(.43, 1.33)
            for j in range(cols):
                if rng.random() < fill:
                    self.pane(mood if rng.random() < .62 else rng.choice(palette),
                              (j+.5-cols/2)*dx, -d/2-.005, z+(k+.2)*dz, dx*.68, dz*.49)


def offices():
    for row, (radius, count) in enumerate([(32.45, 44), (29.5, 34), (26.35, 37)]):
        pitch = 2.1 / count
        for i in range(count):
            a = -1.05 + (i+.5+rng.uniform(-.13, .13))*pitch
            if row == 1 and min(abs(a-b) for b in (-.126, .086, .13, .19)) < .043:
                continue
            if row == 0 and abs(a-.13) < .031:
                continue
            b = Block(a, radius+rng.uniform(-.38, .38), rng.uniform(-.24, .24))
            w = pitch*radius*rng.uniform(.57, .94)
            d = rng.uniform(.74, 1.38)
            h = rng.uniform(*[(1.7, 4.15), (1.28, 3.72), (.52, 1.37)][row])
            if -.17 < a < .235 and row < 2:
                h *= .74
            deco = row == 2 and i % 3 != 1
            base = rng.choice((stone, bronze)) if deco else rng.choice((blue, slate, navy, teal))
            accent = gold if deco else rng.choice((azure, ice, cool, warm, ivory))
            palette = [warm, warm, gold, dim] if deco else [dim, dim, cool, warm, rng.choice((cool, warm, ivory))]
            b.box(base, 0, 0, .16, w, d, h)
            b.windows(w*.88, d, .23, h-.14, palette, max(4, int(w*4.4)), int(h*5.2), .81 if deco else .53)
            b.pane(accent, 0, -d/2-.013, h+.105, w, .024)
            if deco:
                b.box(bronze, 0, 0, h+.16, w*1.055, d*1.04, .058)
                b.box(stone, 0, 0, h+.218, w*.56, d*.72, .16, .8)
                for j in range(5):
                    b.pane(warm, w*(j-2)*.236, -d/2-.018, .23, .026, h-.14)
                if i % 2:
                    b.drum(bronze, h+.378, w*.21, .32, 8, .04)
                    b.drum(gold, h+.698, .018, .15, 5)
            elif i % 3 == 1:
                b.box(base, 0, 0, h+.16, w*.72, d*.72, .23)
                b.box(accent, 0, 0, h+.39, w*.74, d*.74, .033)
                if row != 2:
                    b.drum(silver, h+.42, .015, .31, 5)
                    b.drum(red, h+.73, .024, .039, 5)
            elif i % 3 == 2:
                for j in (-1, 1):
                    b.pane(accent, w*j*.473, -d/2-.013, .22, .022, h-.08)
            else:
                for j in range(3):
                    b.pane(accent, 0, -d/2-.013, h+.026-j*.083, w*.75, .016)


def pearl():
    b = Block(-.126, 29.1)
    for i in range(3):
        x, y = cos(tau*i/3+.5), sin(tau*i/3+.5)
        b.rod(silver, (x*.99, y*.99, .18), (x*.18, y*.18, 2.31), .13, 8, .093)
        b.rod(silver, (x*.163, y*.163, 1.9), (x*.163, y*.163, 5.47), .071, 8)
        b.rod(ice, (x*.223, y*.223, 2.72), (x*.223, y*.223, 5.1), .012, 4)
    for z in (3.04, 3.77, 4.5):
        b.drum(berry, z, .266, .14)
        b.drum(rose, z+.05, .27, .028)
    b.drum(silver, 5.42, .111, 1.12, top=.065)
    b.drum(rose, 6.5, .061, .47, top=.028)
    b.drum(ivory, 6.97, .025, .235, 8, .014)
    b.drum(red, 7.205, .034, .069, 8)
    for z, r in [(2.16, .64), (5.44, .475), (6.49, .139)]:
        # Alternating illuminated latitude belts and ruby facets on the globes.
        for i in range(12):
            l, u = pi*(i/12-.5), pi*((i+1)/12-.5)
            b.drum((berry, rose, berry, berry, rose, navy, silver, berry, rose, berry, berry, rose)[i],
                   z+r*sin(l), max(.006, r*cos(l)), r*(sin(u)-sin(l)), 20, max(.006, r*cos(u)))
        if r > .2:
            b.drum(ivory, z-.044, r*1.035, .027, 20)
            for i in range(16):
                t = i*tau/16
                b.rod(rose, (r*cos(t), r*sin(t), z-.1), (r*cos(t), r*sin(t), z+.05), .013, 4)


def jin_mao():
    b = Block(.084, 28.3, -.11)
    z = .18
    for i, h in enumerate((1.8, .77, .63, .51, .42, .32, .25, .19, .14)):
        w = 1.18 - i*.112
        b.box(blue, 0, 0, z, w, w, h)
        b.windows(w*.94, w, z, h, [dim, warm, cool, ivory], 6, max(1, int(h*7)), .76)
        for j in (-1, 1):
            b.box(silver, j*w*.45, -w*.5, z, .055, .087, h+.06)
            b.pane(warm, j*w*.45, -w*.5-.048, z, .022, h)
        b.box(gold, 0, 0, z+h-.035, w*1.045, w*1.045, .035)
        z += h
    b.drum(silver, z, .129, .28, 8, .036)
    b.drum(ivory, z+.28, .023, .31, 6)
    b.drum(red, z+.59, .034, .041, 6)


def financial_center():
    b = Block(.129, 32.3, .093)
    # One tapering shaft, two sloped jambs and a lintel: the opening is real.
    b.box(blue, 0, 0, .18, 1.55, 1.09, 5.32, .644)
    for k in range(32):
        f = (k+.5)/32
        w = 1.55*(1-.356*f)
        for j in range(6):
            if rng.random() < .69:
                b.pane(rng.choice((cool, dim, dim, warm)), (j-2.5)*w*.145,
                       -w*1.09/3.1-.012, .18+5.32*f, w*.11, .066)
    for s in (-1, 1):
        b.rod(azure, (s*.78, -.55, .18), (s*.50, -.359, 5.51), .033, 5)
        b.rod(ice, (s*.47, -.357, 5.49), (s*.397, -.342, 6.28), .022, 5)
        def edge(z, mid, w):
            x = s*mid
            return [(x-w, -.33, z), (x+w, -.33, z), (x+w, .33, z), (x-w, .33, z)]
        b.loft(blue, edge(5.49, .36, .14), edge(6.26, .363, .05))
    b.box(blue, 0, 0, 6.26, .83, .66, .123)
    for z, w in [(6.37, .83), (6.26, .83), (5.48, 1.03)]:
        b.box(ice, 0, 0, z, w, .72, .036)


def shanghai_tower():
    b = Block(.185, 30.55)
    # Rounded triangular skin twists by 120 degrees. Inset glazing and ribbons
    # are sampled on the same skin so the crown reads even in silhouette.
    def point(f, j, offset=0):
        t = tau*j/15
        spin = 2.094*f
        r = (.895-.353*f+.025*sin(3*pi*f))*(1+.112*cos(3*t)) + offset
        return Vector((cos(t+spin)*r, sin(t+spin)*r, .17+7.54*f+f**8*.22*cos(t)))
    for k in range(39):
        l, u = k/39, (k+1)/39
        for j in range(15):
            a, c = point(l, j), point(l, j+1)
            d, e = point(u, j), point(u, j+1)
            b.face([teal, blue, navy, blue, teal][j%5], a, c, e, d)
            if k%5 == 3 or k >= 37:
                mat = ice if k == 38 else azure
                b.face(mat, point(l, j, .008), point(l, j+1, .008),
                       point(l+.006, j+1, .008), point(l+.006, j, .008))
            if j%5 == 0:
                b.rod(ice if j == 10 else cool, point(l, j, .01), point(u, j, .01), .018, 4)
            if a.y < .25 and rng.random() < .78:
                p, q = point(l+.007, j, .009), point(l+.007, j+1, .009)
                r, s = point(l+.016, j, .009), point(l+.016, j+1, .009)
                b.face(rng.choice((dim, cool, cool, warm, dim)), p.lerp(q, .09), p.lerp(q, .88),
                       r.lerp(s, .88), r.lerp(s, .09))
    b.face(navy, *(point(1, j) for j in range(15)))
    b.drum(red, 7.89, .034, .068, 6)


def waterfront():
    # Continuous stone embankment with a recessed, illuminated waterline.
    b = Block(0, 0)
    def edge(i, r, z):
        t = -1.05 + 2.1*i/80
        return (r*sin(t), r*cos(t), z)
    for i in range(80):
        for mat, z1, z2 in [(navy, 0, .115), (warm, .115, .138), (bronze, .138, .2)]:
            b.face(mat, edge(i, 24, z1), edge(i+1, 24, z1), edge(i+1, 24, z2), edge(i, 24, z2))
        b.face(slate, edge(i, 24, .2), edge(i+1, 24, .2), edge(i+1, 34, .2), edge(i, 34, .2))
        post = Block(-1.05+2.1*i/80, 24.14)
        post.box(bronze, 0, 0, .2, .057, .057, .16)
        post.box(gold, 0, 0, .36, .078, .078, .073)
        if i % 5 == 0:
            post.drum(bronze, .433, .024, .24, 5)
            post.box(ivory, 0, 0, .673, .086, .086, .123)
            post.box(bronze, 0, 0, .796, .118, .118, .053, .23)


def cruise():
    b = Block(-.047, 20, -.15)
    def hull(z, k):
        return [(x*k, y*k, z) for x, y in [(-1.32, -.2), (-1.1, -.29), (.87, -.29),
                (1.24, -.19), (1.51, 0), (1.24, .19), (.87, .29), (-1.1, .29), (-1.32, .2)]]
    b.loft(navy, hull(0, .82), hull(.157, 1))
    b.loft(gold, hull(.157, 1), hull(.181, 1))
    for k in range(3):
        w, d, z = 2.18-k*.36, .48-k*.07, .181+k*.166
        b.box(navy, 0, 0, z, w, d, .137)
        b.box(ivory if k != 1 else rose, 0, 0, z+.137, w+.155, d+.055, .029)
        n = 15-3*k
        for j in range(n):
            b.pane(rng.choice((warm, gold, ivory)), (j+.5-n/2)*w/n, -d/2-.007, z+.027, w/n*.77, .077)
    b.box(silver, .35, 0, .68, .41, .3, .127, .86)
    b.pane(blue, .35, -.16, .711, .332, .056)
    b.rod(silver, (-.21, 0, .68), (-.21, 0, 1.04), .016)
    b.rod(red, (-.21, 0, 1.04), (-.21, 0, 1.091), .026)
    for j in range(17):
        x = (j-8)*.081-.21
        b.box(gold, x, 0, 1.01-.23*abs(j-8)/8, .026, .026, .026)


offices()
pearl()
jin_mao()
financial_center()
shanghai_tower()
waterfront()
cruise()
triangles = 0
for mat, (vertices, polygons) in batches.items():
    mesh = bpy.data.meshes.new(mat.name)
    mesh.from_pydata(vertices, [], polygons)
    mesh.materials.append(mat)
    mesh.update()
    triangles += sum(len(p)-2 for p in polygons)
    scene.collection.objects.link(bpy.data.objects.new('Bund | '+mat.name, mesh))
print(f'Bund: {triangles} triangles, {len(batches)} material batches', flush=True)
assert triangles < 35000
bpy.ops.export_scene.gltf(filepath=str(MODEL), export_format='GLB', export_yup=True,
                          export_apply=True, export_materials='EXPORT')

# Preview-only river and lighting; the client supplies its own animated ripples,
# mist and photographic horizon. None of the following is included in the GLB.
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 8
scene.cycles.max_bounces = 2
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = 1800, 660
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = str(PREVIEW)
scene.world = bpy.data.worlds.new('Blue hour')
scene.world.color = (.006, .012, .034)
scene.view_settings.view_transform = 'AgX'
scene.view_settings.exposure = .35
bpy.ops.object.light_add(type='SUN', rotation=(.9, -.52, -.25))
bpy.context.object.data.energy = .66
bpy.context.object.data.color = (.58, .76, 1)
bpy.ops.mesh.primitive_plane_add(size=110, location=(0, 0, sea-.001))
river = finish('Preview water', (.013, .038, .078), (.001, .004, .011), metal=.64, rough=.19)
bpy.context.object.data.materials.append(river)
tree = river.node_tree
noise = tree.nodes.new('ShaderNodeTexNoise')
noise.inputs['Scale'].default_value = 230
bump = tree.nodes.new('ShaderNodeBump')
bump.inputs['Strength'].default_value = .34
bump.inputs['Distance'].default_value = .063
tree.links.new(noise.outputs['Fac'], bump.inputs['Height'])
tree.links.new(bump.outputs['Normal'], tree.nodes['Principled BSDF'].inputs['Normal'])
bpy.ops.object.camera_add(location=(0, .5, 1.45))
scene.camera = bpy.context.object
scene.camera.data.lens = 21.5
scene.camera.rotation_euler = (Vector((0, 20, 1.12))-scene.camera.location).to_track_quat('-Z', 'Y').to_euler()
bpy.ops.render.render(write_still=True)
