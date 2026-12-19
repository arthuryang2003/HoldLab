"""Rebuild the original HoldLab plush club members with Blender 5.3.

blender --background --python-exit-code 1 --python scripts/blender/build_avatars.py
Append `-- bear fox` to build a subset. Coordinates in this script follow the
client (+Y up, +Z forward); only Part.finish converts them to Blender space.
Every moving part is batched by surface finish, not by individual felt patch.
"""
from math import atan, sin, cos, pi, tau, sqrt
from pathlib import Path
import json
import struct
import sys

import bpy
from mathutils import Vector, Euler

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / 'src/client/assets/models'
PREVIEWS = HERE / 'previews'
# Fur, ears, muzzle, jacket, lapel, neckwear, embroidered details.
PALETTE = {
    'bear':   ('A66543', 'EAA17D', 'FFE0AF', '203456', '395881', 'F5AD39', '472A2B'),
    'shark':  ('649DBF', '397095', 'E2F8FB', '334963', '54748E', '18C9B8', '213551'),
    'lion':   ('F6B74D', 'E88155', 'FFE6AE', '832D44', 'B04A5D', 'FFBB50', '633428'),
    'shiba':  ('E7923F', 'F8B08A', 'FFF1D6', '235C5A', '398582', 'E8663C', '543533'),
    'fox':    ('D86032', '7F3B32', 'FFF2D9', '2D2842', '544265', '42B7A1', '4E292A'),
    'rabbit': ('FFF0D7', 'FFADAD', 'FFFAF0', 'D4A071', 'F0C794', 'B45170', '855050'),
}
# Half-spacing, height above the cheek line, three radii, dark satin pigment.
EYES = {
    'bear':   (.192, .011, .0500, .0570, .023, '35211E'),
    'shark':  (.206, .009, .0470, .0540, .021, '203045'),
    'lion':   (.196, .014, .0490, .0555, .022, '40251B'),
    'shiba':  (.200, .012, .0485, .0530, .021, '39231E'),
    'fox':    (.202, .010, .0505, .0530, .021, '352026'),
    'rabbit': (.189, .008, .0490, .0600, .023, '462A2A'),
}
GOLD, IVORY, INK = 'FFC55C', 'FFFCF0', '211A28'
SIDES = [(-1, 'L'), (1, 'R')]


def linear(hexcode):
    def decode(channel):
        v = channel / 255
        return v / 12.92 if v < .04045 else ((v + .055) / 1.055) ** 2.4
    return tuple(map(decode, bytes.fromhex(hexcode))) + (1.,)


def xyz(v):
    return (v[0], -v[2], v[1])


def material(name, roughness, metal=0, sheen=0):
    mat = bpy.data.materials.new(name)
    mat.use_backface_culling = True
    tree = mat.node_tree
    bsdf = tree.nodes.get('Principled BSDF')
    pigment = tree.nodes.new('ShaderNodeVertexColor')
    pigment.layer_name = 'Dye'
    tree.links.new(pigment.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Roughness'].default_value = roughness
    # glTF stores sheen color, not a separate weight. Encode the strength
    # directly in the tint or round-tripping makes dark velvet look white.
    bsdf.inputs['Sheen Weight'].default_value = 1 if sheen else 0
    bsdf.inputs['Sheen Tint'].default_value = (sheen, sheen*.83, sheen*.72, 1)
    bsdf.inputs['Sheen Roughness'].default_value = .72
    return mat


class Part:
    """Accumulate closed lathed or swept surfaces in a pivot's local frame."""
    def __init__(self, name, loc=(0, 0, 0), parent=None):
        self.name, self.loc, self.parent = name, loc, parent
        self.verts, self.colors, self.faces, self.slots = [], [], [], []

    def rings(self, rows, color, finish='velvet'):
        previous = None
        for i, row in enumerate(rows):
            ring = list(range(len(self.verts), len(self.verts) + len(row)))
            self.verts.extend(xyz(p) for p in row)
            dye = linear(color[i] if isinstance(color, list) else color)
            self.colors.extend([dye] * len(row))
            if previous:
                n, m = len(previous), len(ring)
                for j in range(max(n, m)):
                    face = [previous[j % n]]
                    if n > 1:
                        face.append(previous[(j + 1) % n])
                    if m > 1:
                        face.append(ring[(j + 1) % m])
                    face.append(ring[j % m])
                    self.faces.append(face)
                    self.slots.append(finish)
            previous = ring

    def loft(self, color, profile, n=16, finish='velvet'):
        # Each cross section is (x, height, depth, width radius, depth radius).
        rows = [[(x + rx * sin(tau*j/n), y, z + rz * cos(tau*j/n))
                 for j in range(n if rx else 1)] for x, y, z, rx, rz in profile]
        self.rings(rows, color, finish)

    def oval(self, color, center, radii, rot=(0, 0, 0), n=12, k=8, finish='velvet', taper=0):
        mat = Euler(rot).to_matrix()
        pos = Vector(center)
        x, y, z = radii
        rows = []
        for i in range(k + 1):
            a = pi * (i/k - .5)
            r = cos(a) * (1 - taper*sin(a))
            rows.append([pos + mat @ Vector((x*r*sin(tau*j/n), y*sin(a), z*r*cos(tau*j/n)))
                         for j in range(n if i not in (0, k) else 1)])
        self.rings(rows, color, finish)

    def stroke(self, color, path, radius, n=7, finish='velvet'):
        points = list(map(Vector, path))
        rows = [[points[0]]]
        normal = Vector((0, 0, 1))
        for i, p in enumerate(points):
            direction = (points[min(i+1, len(points)-1)] - points[max(0, i-1)]).normalized()
            across = direction.cross(normal).normalized()
            normal = across.cross(direction).normalized()
            r = radius[i] if isinstance(radius, list) else radius
            rows.append([p + r*(normal*cos(tau*j/n) + across*sin(tau*j/n)) for j in range(n)])
        rows.append([points[-1]])
        self.rings(rows, color, finish)

    def finish(self):
        mesh = None
        if self.verts:
            mesh = bpy.data.meshes.new(self.name + ' • tailored')
            mesh.from_pydata(self.verts, [], self.faces, shade_flat=False)
            slots = list(dict.fromkeys(self.slots))
            for slot in slots:
                mesh.materials.append(bpy.data.materials[slot])
            mesh.polygons.foreach_set('material_index', [slots.index(x) for x in self.slots])
            attr = mesh.color_attributes.new(name='Dye', type='FLOAT_COLOR', domain='POINT')
            attr.data.foreach_set('color', [v for rgba in self.colors for v in rgba])
            mesh.update()
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = self.parent
        obj.location = xyz(self.loc)
        return obj


def outfit(kind):
    fur, _, cream, coat, silk, tie, dark = PALETTE[kind]
    chest = Part('chest')
    chest.loft(coat, [(0,.015,0,0,0), (0,.045,0,.25,.22), (0,.135,0,.36,.31),
                      (0,.27,0,.401,.353), (0,.42,0,.41,.363), (0,.56,0,.389,.34),
                      (0,.7,0,.33,.293), (0,.8,0,.24,.2), (0,.86,0,0,0)], 28, 'wool')
    # A linen bib beneath folded satin lapels, with piping and brass studs.
    chest.oval(IVORY, (0,.553,.296), (.173,.235,.076), (.17,0,0), 18, 10, 'wool')
    for s, label in SIDES:
        lapel = [(s*.015,.325,.365,.008,.008), (s*.061,.397,.36,.043,.027),
                 (s*.128,.5,.338,.06,.032), (s*.204,.571,.287,.077,.04),
                 (s*.195,.594,.281,.044,.027), (s*.198,.607,.28,.078,.036),
                 (s*.182,.682,.239,.051,.028), (s*.15,.731,.211,0,0)]
        chest.loft(silk, lapel, 10, 'wool')
        chest.stroke(GOLD, [(s*.016,.337,.374),(s*.067,.424,.389),(s*.127,.505,.372),
                            (s*.183,.58,.329),(s*.16,.651,.29)], .006, 6, 'brass')
        chest.oval(IVORY, (s*.098,.636,.327), (.064,.099,.042), (.16,0,-s*.72), 10, 6, 'wool')
        if kind in ('shark', 'shiba'):
            if s == 1:
                chest.loft(tie, [(0,.37,.378,0,0),(0,.42,.385,.053,.021),
                                 (0,.54,.394,.032,.019),(0,.589,.391,0,0)], 8, 'wool')
        else:
            chest.oval(tie, (s*.091,.581,.389), (.069,.082,.047), (0,0,-s*1.3), 12, 8, 'wool', -.28)
            chest.oval(GOLD, (s*.09,.591,.435), (.023,.006,.006), (0,0,s*.27), 8, 4, 'brass')
        hand = dark if kind == 'fox' else (cream if kind in ('rabbit','shiba') else fur)
        arm = Part('arm_' + label, (s*.33,.664,.017))
        arm.oval(coat, (0,-.126,.044), (.14,.211,.142), (-.32,0,0), 16, 10, 'wool')
        arm.oval(IVORY, (0,-.261,.096), (.127,.061,.122), (-.32,0,0), 14, 6, 'wool')
        arm.oval(GOLD, (s*.066,-.24,.195), (.023,.022,.013), n=8, k=6, finish='brass')
        arm.oval(hand, (0,-.325,.129), (.131,.109,.127), (-.32,0,0), 14, 9)
        arm.finish()
        paw = Part('seatedPaw_' + label, (s*.2,.121,.161))
        paw.oval(coat, (0,0,0), (.177,.12,.193), finish='wool')
        paw.oval(hand, (0,.01,.158), (.138,.10,.126))
        paw.finish()
        leg = Part('leg_' + label, (s*.177,.18,-.012))
        leg.oval(coat, (0,-.24,0), (.146,.36,.135), n=14, k=10, finish='wool')
        leg.oval('2A2535', (0,-.56,.077), (.153,.103,.223), n=16, k=8, finish='leather')
        leg.oval(GOLD, (0,-.49,.18), (.078,.017,.055), finish='brass')
        leg.finish()
    chest.oval(tie, (0,.58,.415), (.052,.058,.043), finish='wool')
    for y, z in [(.299,.362), (.21,.34)]:
        chest.oval(GOLD, (0,y,z), (.029,.029,.015), finish='brass')
    chest.finish()


def ears(kind, head):
    fur, inner, cream, *_ = PALETTE[kind]
    for s, label in SIDES:
        x = .18 if kind == 'rabbit' else .3
        pivot = (s*x,.321,-.022) if kind != 'shark' else (s*.413,-.03,-.032)
        ear = Part('ear_' + label, pivot, head)
        if kind == 'rabbit':
            # A bent tip and an inset pink panel following the same sweep.
            curve = [(-.11,0,0,0), (0,0,0,.093), (.14,.025,-.01,.119),
                     (.31,.069,.003,.126), (.43,.096,.028,.106),
                     (.495,.099,.057,.074), (.532,.083,.084,0)]
            ear.loft(fur, [(s*dx,y,z,r,r*.69) for y,dx,z,r in curve])
            ear.loft(inner, [(s*dx,.04+y*.83,z+.051,r*.62,r*.35) for y,dx,z,r in curve])
        elif kind in ('fox','shiba'):
            f = 1 if kind == 'fox' else .76
            profile = [(0,-.18,0,0,0), (0,-.082,0,.177,.116),
                       (.028,.026,0,.153,.107), (.054,.133,-.005,.099,.077),
                       (.06,.149,-.007,.09,.071), (.085,.224,-.011,.046,.043),
                       (.083,.246,-.01,.029,.025), (.081,.258,-.01,0,0)]
            colors = [fur]*4 + [cream]*4 if kind == 'fox' else fur
            ear.loft(colors, [(s*a,y*f,z,rx,rz) for a,y,z,rx,rz in profile])
            ear.loft(inner, [(s*.01,-.083,.09,0,0), (s*.023,-.028,.094,.10,.041),
                             (s*.047,.062*f,.083,.068,.034), (s*.07,.177*f,.053,0,0)], 12)
        elif kind == 'shark':
            ear.oval(fur, (s*.05,-.039,-.015), (.069,.166,.121), (.18,0,s*.99), 14, 9, taper=.46)
        else:
            ear.oval(fur, (s*.023,.036,.022), (.159,.162,.105), n=18, k=10)
            ear.oval(inner, (s*.024,.044,.092), (.106,.109,.051), n=16, k=9)
        ear.finish()


def soft_eye(kind, head, wide, side, label):
    x, y, rx, ry, rz, pigment = EYES[kind]
    # Follow the tapered skull's surface. Bake the tilt into the vertices so
    # the blink pivot stays upright and both lids meet through the eye center.
    t = y / .432
    section = 1 - .084*t
    z = .422 * sqrt((1 - t*t)*section**2 - (x/wide)**2)
    yaw = side * atan(.422**2 * x / (wide**2 * z))
    slope = .422**2 * section * (t*section + .084*(1-t*t)) / (.432*z)
    tilt = (-atan(slope*cos(yaw)), yaw, 0)
    eye = Part('eye_' + label, (side*x, y, z-.004), head)
    eye.oval(pigment, (0,0,0), (rx,ry,rz), tilt, 18, 12, 'satin')
    gleam = Euler(tilt).to_matrix() @ Vector((-.23*rx,.30*ry,.91*rz))
    eye.oval('EBD8BB', gleam, (.008,.0085,.003), tilt, 10, 6, 'satin')
    eye.finish()


def headpiece(kind):
    fur, inner, cream, _, _, _, dark = PALETTE[kind]
    head = Part('head', (0,1.07,.065)).finish()
    face = Part('face', parent=head)
    shark = kind == 'shark'
    wide = .502 if shark else .476
    face.oval(fur, (0,0,0), (wide,.432,.422), n=32, k=22, taper=.084)
    ears(kind, head)
    if shark:
        face.loft(fur, [(0,.31,-.081,0,0), (0,.352,-.086,.112,.188),
                        (0,.444,-.104,.09,.139), (0,.556,-.145,.059,.082),
                        (0,.635,-.217,.034,.04), (0,.661,-.256,0,0)])
        face.oval(cream, (0,-.174,.291), (.383,.17,.15), n=24, k=14)
        face.stroke(INK, [(i*.025,-.157+.059*(i/7)**2,.444-.017*(i/7)**2)
                          for i in range(-7,8)], .012, 8)
    elif kind == 'lion':
        face.oval('954123', (0,-.006,-.113), (.529,.528,.29), n=22, k=14)
        for i in range(14):
            a = tau*i/14
            face.oval(['BE552A','D96A28','BB5127'][i%3],
                      (.429*sin(a),.421*cos(a),-.089), (.159,.186,.216),
                      (0,0,-a+.24), 12, 8, taper=.24)
        for i in range(11):
            a = tau*(i+.5)/11
            face.oval('E78530', (.413*sin(a),.406*cos(a),.014),
                      (.125,.128,.137), (0,0,-a+.22), 10, 7)
    if not shark:
        face.oval(cream, (0,-.175,.347), (.235,.145,.121), n=22, k=12)
        for s, _ in SIDES:
            face.oval(cream, (s*.074,-.147,.392), (.135,.098,.097), n=16, k=10)
            smile = [(0,-.151,.483), (s*.027,-.18,.481), (s*.054,-.191,.481),
                     (s*.081,-.188,.482), (s*.102,-.17,.488)]
            face.stroke(dark, smile, [.01,.011,.011,.011,.006], 8)
        face.stroke(dark, [(0,-.113,.491),(0,-.152,.482)], .01)
        nose = 'E68687' if kind == 'rabbit' else INK
        face.oval(nose, (0,-.106,.488), (.061,.042,.036), n=16, k=10, finish='glass', taper=-.33)
        face.oval('FFDCD0', (-.015,-.096,.522), (.015,.006,.004), n=8, k=5, finish='glass')
    for s, label in SIDES:
        if kind in ('fox','shiba'):
            face.oval(cream, (s*.265,-.181,.285), (.176,.10,.105),
                      (0,s*.52,s*.35), 16, 9)
            face.oval(cream, (s*.379,-.166,.201), (.086,.142,.098),
                      (0,s*.44,-s*1.04), 12, 8, taper=.6)
        soft_eye(kind, head, wide, s, label)
        if not shark:
            brow = cream if kind in ('shiba', 'fox') else dark
            h = .032 if kind in ('shiba', 'fox') else .013
            face.oval(brow, (s*.193,.151,.354), (.048,h,.017), (-.3,s*.41,-s*.23), 12, 6)
        if shark:
            face.oval(dark, (s*.044,-.067,.423), (.011,.008,.006), n=8, k=6)
            face.loft(IVORY, [(s*.119,-.168,.433,0,0), (s*.119,-.122,.437,.024,.012),
                              (s*.119,-.115,.436,0,0)], 8)
            for i in range(3):
                face.oval(inner, (s*(.446+i*.015),-.031,.2-i*.038), (.01,.053,.011),
                          (.29,0,-s*.13), 8, 5)
        pink_z = .346 if shark else (.372 if kind in ('fox','shiba') else .33)
        face.oval('FF9189' if kind != 'bear' else 'F59779', (s*.295,-.103,pink_z),
                  (.072,.036,.017), (.14,s*.58,0), 14, 7)
    face.finish()


def make_tail(kind):
    fur, _, cream, *_ = PALETTE[kind]
    if kind in ('bear','rabbit'):
        part = Part('tail', (0,.26,-.346))
        part.oval(fur, (0,0,0), (.131,.126,.128))
        if kind == 'rabbit':
            for i in range(6):
                a = i*tau/6
                part.oval(cream, (.073*cos(a),.073*sin(a),-.036), (.079,.078,.091), n=10,k=6)
    else:
        part = Part('tail', (.27,.27,-.245))
        if kind == 'shiba':
            path = [(.147 + .151*sin(a),.156 - .151*cos(a),-.074+i*.006)
                    for i,a in enumerate([-.94 + j*.295 for j in range(20)])]
            part.stroke(fur, path, [.073]+[.099]*18+[.076], 12)
            part.oval(cream, path[-1], (.091,.11,.093), (0,0,.38))
        elif kind == 'fox':
            part.loft([fur]*5 + [cream]*4, [(0,-.052,0,0,0),(.05,.016,0,.088,.08),
                      (.17,.101,-.032,.148,.123), (.254,.21,-.054,.17,.15),
                      (.291,.302,-.065,.15,.136), (.3,.314,-.066,.145,.13),
                      (.342,.391,-.072,.107,.104),(.36,.473,-.078,.043,.05),
                      (.345,.527,-.082,0,0)])
        elif kind == 'lion':
            part.stroke(fur, [(0,0,0),(.11,0,-.03),(.19,.053,-.05),(.242,.14,-.06),
                              (.284,.25,-.07)], .045, 9)
            part.oval('CF6028', (.293,.252,-.07), (.087,.13,.091), (0,0,-.46), taper=.32)
        else:
            part.oval(fur, (.113,.06,-.025), (.189,.084,.082), (0,0,.31))
            for side, _ in SIDES:
                part.oval(fur, (.279,.104+side*.067,-.033), (.072,.15,.051), (0,0,-side*.56))
    part.finish()


def preview(kind):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 12
    scene.cycles.use_denoising = True
    scene.render.resolution_x = scene.render.resolution_y = 600
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.world = bpy.data.worlds.new('Club studio')
    scene.world.color = (.19,.23,.32)
    for side, label in SIDES:
        bpy.data.objects['leg_' + label].hide_render = True
    focus = Vector((0,0,.94 if kind == 'rabbit' else .825))
    bpy.ops.object.camera_add(location=(1.75,-7,2.11))
    cam = scene.camera = bpy.context.object
    cam.rotation_euler = (focus-cam.location).to_track_quat('-Z','Y').to_euler()
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 2.23 if kind == 'rabbit' else 2.02
    for loc, power, size, tint in [((-2.6,-3.8,4),420,3,(1,.83,.70)),
                                  ((3,-2.6,2.1),240,3,(.75,.86,1)),
                                  ((1,2.7,3.1),470,2,(1,.75,.52))]:
        bpy.ops.object.light_add(type='AREA', location=loc)
        light = bpy.context.object
        light.rotation_euler = (focus-light.location).to_track_quat('-Z','Y').to_euler()
        light.data.energy, light.data.size, light.data.color = power, size, tint
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0,0,0))
    floor = bpy.data.materials.new('Studio slate')
    floor.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = (.032,.056,.085,1)
    bpy.context.object.data.materials.append(floor)
    scene.render.filepath = str(PREVIEWS / f'avatar-{kind}.png')
    bpy.ops.render.render(write_still=True)


def export(kind):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    material('velvet', .71, sheen=.13)
    material('wool', .59, sheen=.09)
    material('brass', .32, metal=.45)
    material('leather', .4)
    material('glass', .18)
    material('satin', .52)
    outfit(kind)
    headpiece(kind)
    make_tail(kind)
    path = OUT / f'avatar-{kind}.glb'
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', export_yup=True,
                              export_apply=True, export_materials='EXPORT',
                              export_animations=False, export_cameras=False, export_lights=False)
    buf = path.read_bytes()
    gltf = json.loads(buf[20:20+struct.unpack_from('<I',buf,12)[0]])
    nodes = {node['name']: node for node in gltf['nodes']}
    assert {'head','chest','tail','face'} <= nodes.keys()
    for part in ('ear','leg','arm','eye','seatedPaw'):
        assert {part+'_L',part+'_R'} <= nodes.keys()
    primitives = [p for mesh in gltf['meshes'] for p in mesh['primitives']]
    assert all('COLOR_0' in p['attributes'] for p in primitives), 'Missing fabric pigment'
    tris = sum(gltf['accessors'][p['indices']]['count']//3 for p in primitives)
    print(f'AVATAR {path.name}: {tris} tris, {len(primitives)} batches, {len(buf)} bytes, {list(nodes)}',flush=True)


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    PREVIEWS.mkdir(parents=True, exist_ok=True)
    requested = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else list(PALETTE)
    for name in requested:
        export(name)
    for name in requested:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(OUT / f'avatar-{name}.glb'))
        preview(name)
