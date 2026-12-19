"""HoldLab plush dealers, adapted from the supplied plush reference. Run: blender -b --factory-startup -P scripts/blender/build_dealers.py
Optional arguments after --: miku sakura yuki --no-preview. Only Blender's bundled NumPy is needed.
All design coordinates below are local to their animation pivot, in glTF axes (+Y up, +Z forward).
"""
from pathlib import Path
from math import sin, cos, pi, sqrt, exp, tan, radians, degrees, atan2
import json
import struct
import sys

import bpy
from mathutils import Vector
import numpy as np

HERE = Path(__file__).resolve().parent
MODELS = HERE.parents[1] / 'src/client/assets/models'
PREVIEWS = HERE / 'previews'
TAU = 2 * pi
STYLES = {
    # hair: lowlight, base, light, glint / uniform, facing, silk, jewel
    'miku': ('488F99', '75CBC7', '93DCD5', 'C3F1E5',
             '102637', '195061', '1C8781', '42EBD1'),
    'sakura': ('A75371', 'E78DA4', 'F1A9B8', 'FFDDDC',
               '361A32', '702E4D', 'B03F60', 'FF9EAF'),
    'yuki': ('7D77A6', 'BFBAE0', 'D1CEE9', 'F4EFFC',
             '151D3A', '37376B', '6561AB', '98CEFF'),
}


def rgb(code):
    return np.array(tuple(bytes.fromhex(code)), dtype=np.float32) / 255


def linear(code):
    c = rgb(code)
    return (*np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4), 1.)


def portrait(style):
    """Paint directly in the face's planar UV, avoiding poles or mirrored features behind the ears."""
    dim = 1024
    axis = ((np.arange(dim, dtype=np.float32) + .5) / dim - .5) * 1.02
    X, Y = np.meshgrid(axis, axis)
    x = abs(X)
    pic = np.full((dim, dim, 3), rgb('FBE1CE'), np.float32)

    def fade(a):
        return np.clip(a, 0., 1.)

    def paint(color, a):
        color = rgb(color) if isinstance(color, str) else color
        pic[:] += (color - pic) * fade(a)[..., None]

    def soft(cx, cy, rx, ry):
        return np.exp(-(((x - cx) / rx) ** 2 + ((Y - cy) / ry) ** 2))

    def edge(dist):
        return fade(.5 - dist * 920)

    def stroke(u, v, thickness, halfwidth):
        return edge(np.maximum(abs(v) - thickness, abs(u) - halfwidth))

    # Simple stitched features. There is deliberately no sclera, limbal ring, nose or eyeliner.
    thread = '4A3431'
    brow = {'miku':'80655E','sakura':'8F5B62','yuki':'74687F'}[style]
    # Soft thread shadows below the fringe, around the jaw and at the cheeks.
    fringe = .063 - .113*np.exp(-((X - (-.038 if style=='sakura' else .038))/.093)**2)
    paint('EDBCA5',.23*soft(.32,-.216,.083,.132)+.27*fade((-Y-.323)/.11)
          +.22*np.exp(-((Y-fringe)/.069)**2)+.16*fade((x-.325)/.092))
    blush = np.hypot((x-.233)/.063,(Y+.216)/.028)
    paint('F5ACA8',.95*np.exp(-.78*blush**3)+.16*soft(.233,-.216,.083,.041))
    # One small, continuous, round-ended stitched smile. It stays in the blink portrait.
    smile_half,smile_y = .042,-.257
    curve = smile_y+.012*(np.minimum(x,smile_half)/smile_half)**2
    paint(thread,edge(np.hypot(np.maximum(0,x-smile_half),Y-curve)-.0046))
    cx,cy = .165,-.135
    brow_u = (x-cx)/.046
    arch = .004+.011*fade(1-brow_u**2)-.002*brow_u
    paint(brow,.58*stroke(x-cx,Y-arch,.0011+.0019*fade(1-brow_u**2),.046))
    closed = pic.copy()
    # A's short capsule stitch, with a diffused warm glint rather than a white dot.
    eye_rx,eye_ry = .0308,.0573
    pill = np.hypot((x-cx)/eye_rx,np.maximum(0,abs(Y-cy)-.015)/(eye_ry-.015))
    paint(thread,edge((pill-1)*eye_rx))
    paint('FFEBD7',.19*np.exp(-(((abs(X+.008)-cx)/.0063)**2+((Y-cy-.032)/.005)**2)))
    opened = pic
    pic = closed
    u = np.minimum(abs(x-cx)/.047,1.)
    crease = cy-.014+.029*(1-u*u)
    paint(thread,edge(np.hypot(np.maximum(0,abs(x-cx)-.047),Y-crease)-.005))
    pic = opened
    images = {}
    for key, pixels in [('Porcelain', pic), ('Blink', closed)]:
        img = bpy.data.images.new(key + '-' + style, width=dim, height=dim, alpha=False)
        rgba = np.ones((dim, dim, 4), dtype=np.float32)
        rgba[:, :, :3] = pixels
        img.pixels.foreach_set(rgba.ravel())
        img.update()
        img.pack()
        images[key] = img
    return images


def palette(style):
    colors = dict(zip(('shadow', 'hair', 'light', 'glint', 'vest', 'lapel', 'silk', 'gem'), STYLES[style]))
    colors.update(skin='FBE1CE', blouse='FFFCFB', cuff='ECE9EF', pearl='FFF9EB', gold='F6C56A',
                  piping='D99540', ribbon='231B38', petal='FFCFCD', core='DC6474', hosiery='302D41', heel='171A2C', Porcelain='FFFFFF')
    colors['Blink'] = 'FFFFFF'
    # Subtle silk-on-felt strands, tuned to the three base hair colors.
    colors['satin'] = {'miku':'86D5CE','sakura':'EB9CB0','yuki':'CBC6E9'}[style]
    images = portrait(style)
    mats = {}
    for name, color in colors.items():
        mat = bpy.data.materials.new(name)
        if bpy.app.version < (5, 0, 0):
            mat.use_nodes = True
        mat.diffuse_color = linear(color)
        bs = mat.node_tree.nodes.get('Principled BSDF')
        bs.inputs['Base Color'].default_value = mat.diffuse_color
        bs.inputs['Roughness'].default_value = {'gold': .235, 'gem': .14, 'pearl': .21, 'silk': .33,
                                                'lapel': .41, 'vest': .61, 'blouse': .66, 'Porcelain': .96, 'Blink': .96, 'skin': .93, 'hair': .91, 'light': .91, 'shadow': .93}.get(name, .49)
        bs.inputs['Metallic'].default_value = .67 if name in ('gold', 'piping') else .12 if name in ('gem', 'silk') else 0
        if name in ('hair','skin','Porcelain','Blink','blouse','cuff','vest','lapel','hosiery'):
            bs.inputs['Specular IOR Level'].default_value = .14
            bs.inputs['Sheen Weight'].default_value = .065
        if name in images:
            tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
            tex.image = images[name]
            mat.node_tree.links.new(tex.outputs['Color'], bs.inputs['Base Color'])
        mats[name] = mat
    return mats


def xyz(p):
    return (p[0], -p[2], p[1])


def pivot(name, parent=None, pos=(0, 0, 0), yaw=0):
    node = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(node)
    node.parent = parent
    node.location = xyz(pos)
    node.rotation_euler.z = yaw
    return node


def smooth(points, steps):
    """Piecewise Catmull–Rom interpolation, including the two strand widths."""
    pts = np.array(points, dtype=float)
    curve = []
    for i in range(len(pts) - 1):
        a, b, c, d = pts[max(0, i - 1)], pts[i], pts[i+1], pts[min(i+2, len(pts)-1)]
        for j in range(steps):
            t = j / steps
            curve.append(.5 * (2*b + (c-a)*t + (2*a-5*b+4*c-d)*t*t + (3*(b-c)+d-a)*t*t*t))
    return [*curve, pts[-1]]


# Reference A. Measure the skull with its temple locks, but without bows or tails.
HEAD_HEIGHT, HEAD_WIDTH = 1.30, 1.43
HEAD_SCALE = HEAD_HEIGHT/(.465+.433)
# Extend only the lower legs and shoes. The rest of reference A moves as one unit.
LEG_LIFT = .088
CHIN = HEAD_HEIGHT * 1.05 + LEG_LIFT
HEAD_Y = CHIN + .433*HEAD_SCALE
HEIGHT = CHIN + HEAD_HEIGHT
HEM, WAIST = .445 + LEG_LIFT, .807 + LEG_LIFT
ARM_ANGLE, ARM_DROP = radians(30), .377
LOCK = [(.278,.326,.126,.001,.001),(.372,.202,.183,.088,.103),
        (.406,.058,.195,.091,.115),(.409,-.119,.184,.083,.116),(.39,-.236,.187,.074,.102),
        (.348,-.306,.205,.056,.076),(.299,-.34,.235,.031,.034),(.278,-.344,.249,.001,.001)]
HEAD_X = HEAD_WIDTH / (2*max(x+rx for x,y,z,rx,rz in smooth(LOCK,4)))


def cranial(p):
    x,y,z = p
    return x*HEAD_X, y*HEAD_SCALE, z*HEAD_SCALE*.957


class Batch:
    """One mesh per rigid part; glTF batches each material, not every ribbon or bead."""
    def __init__(self, parent, name):
        self.parent, self.name = parent, name
        self.verts, self.polys, self.indices, self.colors = [], [], [], []

    def grid(self, rows, mat, wrap=True, reverse=False):
        if mat not in self.colors:
            self.colors.append(mat)
        idx = self.colors.index(mat)
        start = len(self.verts)
        n = len(rows[0])
        for j, row in enumerate(rows):
            self.verts.extend(row)
            if j:
                for i in range(n if wrap else n - 1):
                    a = start + (j - 1) * n
                    b, c = a + i, a + (i + 1) % n
                    face = (b, c, c + n, b + n)
                    self.polys.append(face[::-1] if reverse else face)
                    self.indices.append(idx)

    def ball(self, mat, pos, radii, n=10, m=6, roll=0):
        x, y, z = pos
        rx, ry, rz = radii
        rows = []
        for j in range(m + 1):
            lat = (j / m - .5) * (pi - .002)
            row = []
            for i in range(n):
                a = i * TAU / n
                dx, dy = rx * sin(a) * cos(lat), ry * sin(lat)
                row.append((x + dx*cos(roll)-dy*sin(roll), y + dx*sin(roll)+dy*cos(roll), z + rz*cos(a)*cos(lat)))
            rows.append(row)
        self.grid(rows, mat)

    def strand(self, mat, points, depth=1., steps=3, n=8, front=False):
        path = smooth(points, steps)
        rows = []
        for i, p in enumerate(path):
            along = Vector(path[min(i+1, len(path)-1)][:3] - path[max(i-1, 0)][:3]).normalized()
            if front:
                wide = Vector((0, 0, 1)).cross(along).normalized()
            else:
                axis = Vector((1, 0, 0)) if abs(along.x) < .99 else Vector((0, 1, 0))
                wide = (axis - along * along.dot(axis)).normalized()
            thick = along.cross(wide).normalized()
            r = max(.0001, p[3])
            h = max(.0001, p[4]) if len(p) > 4 else depth * r
            rows.append([Vector(p[:3]) + wide * (r*cos(i*TAU/n)) + thick * (h*sin(i*TAU/n)) for i in range(n)])
        self.grid(rows, mat)

    def cord(self, mat, pts, size=.005, steps=2):
        self.strand(mat, [(*p, size) for p in pts], n=6, steps=steps)

    def bezel(self, pos, radius, insert='gem', n=14):
        """Front-facing turned gold button, with a bevel and an inset centre."""
        x,y,z = pos
        rings = [(1.,0.),(1.,.23),(.82,.4),(.62,.41),(.53,.27)]
        self.grid([[(x+radius*r*cos(i*TAU/n), y+radius*r*sin(i*TAU/n), z+radius*d)
                    for i in range(n)] for r,d in rings],'gold')
        self.ball(insert,(x,y,z+.27*radius),(.58*radius,.58*radius,.23*radius),n,5)

    def finish(self):
        mesh = bpy.data.meshes.new(self.name)
        vertices = self.verts
        if self.parent.name == 'headGroup':
            vertices = [cranial(p) for p in self.verts]
        elif self.parent.name.startswith('sway_'):
            vertices = [cranial(p) for p in self.verts]
        mesh.from_pydata([xyz(p) for p in vertices], [], self.polys)
        mesh.materials.clear()
        for name in self.colors:
            mesh.materials.append(MATERIALS[name])
        mesh.polygons.foreach_set('material_index', np.array(self.indices, dtype=np.int32))
        mesh.polygons.foreach_set('use_smooth', np.ones(len(self.polys), dtype=np.bool_))
        if self.name in ('face', 'blinkFace'):
            uv = mesh.uv_layers.new(name='Portrait')
            for loop in mesh.loops:
                x, y, z = self.verts[loop.vertex_index]
                u = .5 + x / 1.02
                uv.data[loop.index].uv = (u + (float(x > 0) - u) * min(1, max(0, -z * 12)), .5 + y / 1.02)
        mesh.update()
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = self.parent
        return obj


def head_sculpt(parent, style):
    # Broad rounded cheeks roll under a tiny rounded chin, with no sharp jaw planes.
    jaw = {'miku':1.,'sakura':1.015,'yuki':.985}[style]
    profile = [(-.433,.001,.001,.097),(-.427,.09,.099,.096),(-.407,.174*jaw,.171,.084),
               (-.377,.253*jaw,.227,.066),(-.329,.329*jaw,.28,.05),(-.266,.383*jaw,.322,.036),
               (-.181,.415*jaw,.345,.022),(-.088,.424,.364,.009),(.022,.428,.375,.001),
               (.14,.416,.362,-.008),(.251,.374,.325,-.016),(.35,.298,.25,-.02),
               (.411,.168,.15,-.025),(.44,.001,.001,-.03)]
    face = Batch(parent, 'face')
    rows = []
    for y, rx, rz, offset in smooth(profile, 3):
        row = []
        for i in range(72):
            a = TAU * i / 72
            x = rx * sin(a)
            z = offset + rz * (cos(a)**.78 if cos(a) > 0 else cos(a))
            if cos(a) > 0:
                def bump(cx, cy, sx, sy):
                    return exp(-(((abs(x)-cx)/sx)**2 + ((y-cy)/sy)**2))
                z += (.007*bump(.232, -.215, .123, .092)) * min(1., cos(a)*3)
            row.append((x, y, z))
        rows.append(row)
    face.grid(rows, 'Porcelain')
    face.finish()
    # A hidden texture carrier for the runtime blink, fully inside the opaque head.
    blink = Batch(parent, 'blinkFace')
    blink.grid([[(-.02, -.02, 0), (.02, -.02, 0)], [(-.02, .02, 0), (.02, .02, 0)]], 'Blink', False)
    blink.finish()


def tuft(batch,material,profile,side=1,segments=20,steps=4,shine=None):
    """Padded horizontal rings. The optional tapered silk inset hugs the curved section."""
    path = smooth(profile,steps)
    rows = []
    for x,y,z,rx,rz in path:
        rows.append([(side*x+max(.0001,rx)*sin(i*TAU/segments),y,z+max(.0001,rz)*cos(i*TAU/segments))
                     for i in range(segments)])
    batch.grid(rows,material,reverse=True)
    if shine is not None:
        band = []
        for j,(x,y,z,rx,rz) in enumerate(path[2:-2]):
            t = j/(len(path)-5)
            a = shine + .17*sin(1.4*pi*t)
            width = .085*sin(pi*t)**1.5 + .0002
            band.append([(side*(x+rx*sin(u)), y, z+rz*cos(u)+.0019) for u in (a-width,a,a+width)])
        batch.grid(band,'satin',False,side>0)


def crown(parent,style):
    hair = Batch(parent,'Coiffure')
    cap = []
    for j in range(23):
        row = []
        for i in range(72):
            a = TAU*i/72
            stop = 1.28+1.43*min(1,((1-cos(a))*.94)**1.34)
            b = .002+(stop-.002)*(1-j/22)
            row.append((.477*sin(a)*sin(b),.465*cos(b),-.021+.445*cos(a)*sin(b)))
        cap.append(row)
    hair.grid(cap,'hair')
    # Three large folded felt shapes frame the face. The centre panel falls between the eyes.
    shift = -1 if style=='sakura' else 1
    tuft(hair,'hair',[(-.049,.417,.122,.002,.002),(-.046,.372,.215,.116,.065),
        (-.045,.29,.294,.169,.08),(-.031,.176,.348,.177,.086),(-.014,.089,.383,.146,.065),
        (.016,.002,.399,.096,.052),(.044,-.071,.398,.049,.035),(.065,-.114,.395,.022,.019),
        (.069,-.12,.397,.001,.001)],shift,28,4,-.43)
    # Overlapping inner lock softens the transition from the crown to the forelock.
    tuft(hair,'hair',[(-.177,.347,.169,.001,.001),(-.18,.261,.264,.064,.052),
        (-.183,.171,.336,.058,.055),(-.169,.083,.36,.039,.047),
        (-.129,.016,.379,.02,.023),(-.11,-.011,.383,.001,.001)],shift,16,3,.24)
    for s in (-1,1):
        tuft(hair,'hair',[(.121,.407,.117,.001,.001),(.164,.327,.224,.126,.079),
            (.221,.225,.276,.152,.091),(.249,.127,.307,.121,.082),(.282,.048,.317,.08,.064),
            (.295,-.013,.303,.035,.03),(.302,-.026,.301,.001,.001)],s,20,4,.17)
        # Rounded side locks bend back under the cheek, leaving the blush visible.
        tuft(hair,'hair',LOCK,s,24,4,.08)
        hair.ball('skin',(s*.408,-.129,.01),(.047,.076,.05),10,6)
    if style=='miku':
        # Gold snow-cross barrette, with a tiny pearl where the arms meet.
        x,y,z = -.361,.066,.327
        for i in range(8):
            a = i*pi/4+.19
            length = .065 if i%2==0 else .038
            def point(d,side=0):
                return (x+d*cos(a)-side*sin(a),y+d*sin(a)+side*cos(a),z+.18*d*cos(a))
            hair.cord('gold',[point(.004),point(length)],.006 if i%2==0 else .004,1)
            if i%2==0:
                hair.cord('gold',[point(.051,-.014),point(.035),point(.051,.014)],.0038,1)
        hair.ball('gold',(x,y,z+.002),(.021,.021,.012),12,6)
        hair.ball('pearl',(x,y,z+.011),(.014,.014,.009),10,6)
    elif style=='sakura':
        # Offset inner petals, a gold stamen cluster and a graduated pearl drop.
        x,y,z = .37,.099,.315
        for i in range(5):
            a = i*TAU/5+.1
            hair.ball('petal',(x+.052*sin(a),y+.052*cos(a),z),(.039,.06,.028),12,7,-a)
            a += pi/5
            hair.ball('core',(x+.033*sin(a),y+.033*cos(a),z+.022),(.025,.037,.015),10,6,-a)
            hair.ball('gold',(x+.026*sin(a),y+.026*cos(a),z+.037),(.008,)*3,8,4)
        hair.ball('gold',(x,y,z+.037),(.026,.026,.014),12,6)
        hair.ball('pearl',(x,y,z+.049),(.016,.016,.011))
        hair.cord('gold',[(.423,.039,.317),(.44,-.031,.314),(.436,-.136,.307)],.0038)
        for i in range(4):
            hair.ball('pearl',(.437,-.006-.041*i,.313),(.011+.003*i,)*3,10,6)
        hair.ball('gold',(.437,-.112,.313),(.017,.007,.015),10,4)
    elif style=='yuki':
        curve = [(.346,.137,.363),(.389,.107,.341),(.429,.062,.315)]
        for s in (-1,1):
            hair.cord('gold',[(s*x,y,z) for x,y,z in curve],.008)
            hair.cord('gold',[(s*x,y-.039,z) for x,y,z in curve],.005)
            for x,y,z in curve:
                hair.ball('pearl',(s*x,y,z+.006),(.024,)*3,10,6)
    hair.finish()


def hanging_hair(head,style,s):
    anchor = (.382*s,.189,-.111) if style=='miku' else (.279*s,.059,-.152)
    node = pivot('sway_R' if s>0 else 'sway_L',head,cranial(anchor))
    hair = Batch(node,'Cascade'+('R' if s>0 else 'L'))
    if style=='miku':
        # One uninterrupted padded teardrop on each side, widening into a kicked-out hem.
        tuft(hair,'hair',[(0,.047,0,.002,.002),(.093,.007,-.005,.083,.092),
            (.143,-.119,-.034,.084,.094),(.158,-.305,-.052,.076,.091),
            (.165,-.557,-.06,.077,.098),(.183,-.811,-.053,.093,.119),
            (.205,-1.047,-.039,.121,.145),(.231,-1.224,-.027,.147,.164),
            (.261,-1.319,-.02,.147,.158),(.295,-1.37,-.013,.12,.122),
            (.322,-1.398,0,.073,.061),(.342,-1.404,.001,.001,.001)],s,28,4,-.22)
        # Match the selected reference's swept hem without scaling the animated pivot.
        drop = (HEAD_Y-LEG_LIFT+.189*HEAD_SCALE-(HEM-LEG_LIFT)*.54)/(1.404*HEAD_SCALE)
        hair.verts = [(x,y*drop,z) for x,y,z in hair.verts]
        # Two folded satin loops with a narrow gold rim and a pearl-set tie.
        for k in (-1,1):
            hair.strand('lapel',[(s*.099,0,.303,.02),(s*.115,k*.041,.312,.037),
                        (s*.138,k*.081,.302,.055),(s*.146,k*.109,.291,.04),
                        (s*.141,k*.117,.288,.002)],.59,steps=3,n=16,front=True)
            hair.strand('silk',[(s*.098,0,.321,.012),(s*.115,k*.049,.335,.021),
                        (s*.136,k*.082,.331,.034),(s*.148,k*.104,.313,.003)],.45,steps=3,n=12,front=True)
            hair.cord('gold',[(s*.107,k*.026,.338),(s*.144,k*.05,.34),
                      (s*.175,k*.078,.324),(s*.169,k*.104,.307)],.0034,3)
        hair.ball('gold',(s*.099,0,.334),(.034,.037,.024),14,8)
        hair.ball('silk',(s*.099,0,.346),(.026,.029,.019),12,7)
        hair.ball('pearl',(s*.099,0,.361),(.014,)*3,10,6)
    else:
        tuft(hair,'hair',[(-.106,.217,-.116,.001,.001),(-.073,.068,-.144,.216,.13),
            (-.049,-.212,-.142,.26,.173),(-.032,-.542,-.129,.27,.166),
            (-.023,-.799,-.107,.261,.158),(-.028,-1.009,-.086,.229,.134),
            (-.047,-1.107,-.072,.139,.098),(-.073,-1.127,-.064,.001,.001)],s,24,4,.56)
        if style=='sakura':
            tuft(hair,'hair',[(.071,.09,.018,.002,.002),(.157,-.064,.075,.103,.135),
                (.18,-.249,.094,.109,.139),(.139,-.442,.109,.103,.129),
                (.208,-.634,.113,.12,.14),(.226,-.771,.116,.108,.128),
                (.161,-.924,.137,.116,.123),(.141,-1.035,.151,.093,.105),
                (.192,-1.125,.158,.073,.07),(.208,-1.144,.164,.002,.002)],s,24,5,-.22)
            tuft(hair,'satin',[(.196,-.445,.016,.002,.002),(.244,-.617,.052,.067,.084),
                (.277,-.805,.056,.082,.103),(.256,-.957,.045,.085,.082),
                (.184,-1.035,.04,.04,.05),(.144,-1.046,.05,.001,.001)],s,16,4)
        else:
            # Three continuous locks cross over and under one another in a flattened plait.
            for strand,mat in enumerate(('hair','satin','light')):
                path = []
                for i in range(37):
                    t = i/36
                    a = 3.5*pi*t + strand*TAU/3
                    taper = 1-.24*t-.42*t**12
                    x = .152+.039*sin(pi*t)-.019*t + .054*taper*cos(a)
                    z = .14+.077*t+.033*taper*sin(2*a)
                    path.append((s*x,-.226-.812*t,z,.049*taper))
                hair.strand(mat,path,.96,steps=1,n=12)
            hair.ball('silk',(s*.133,-1.038,.218),(.063,.032,.061),14,8)
            for dy in (-.017,.017):
                hair.ball('gold',(s*.133,-1.038+dy,.218),(.062,.009,.063),14,5)
            hair.ball('pearl',(s*.133,-1.039,.278),(.021,)*3,12,6)
            tuft(hair,'hair',[(.133,-1.043,.217,.036,.035),(.135,-1.105,.216,.065,.058),
                 (.119,-1.164,.219,.059,.05),(.089,-1.196,.224,.001,.001)],s,16,4,.21)
    hair.finish()


def uniform(root, style):
    body = Batch(root, 'Atelier')
    outline = [(.9,.464,.284,.005),
               (1.13,.412,.264,.011),(1.29,.382,.249,.019),(1.44,.39,.255,.02),
               (1.63,.447,.301,.023),(1.765,.494,.338,.025),(1.884,.505,.318,.021),
               (1.979,.464,.258,.019),(2.044,.362,.192,.022),(2.091,.177,.136,.023),(2.099,.002,.001,.022)]

    def lathe(mat, profile, n=32):
        body.grid([[(rx*sin(i*TAU/n),y,offset+rz*cos(i*TAU/n)) for i in range(n)] for y,rx,rz,offset in profile],mat)

    surface = np.array(smooth(outline,3))
    lathe('vest',surface,40)
    lathe('vest',[(.9,.001,.001,0),outline[0]])
    lathe('skin',smooth([(2.051,.16,.135,.028),(2.136,.134,.119,.021),(2.194,.126,.117,.008),(2.26,.142,.132,.01),(2.39,.176,.155,.023)],3))
    lathe('blouse',[(2.052,.206,.173,.029),(2.092,.173,.154,.024),(2.143,.15,.14,.022)])

    def front(x, y, h=.01):
        rx, rz, offset = [np.interp(y,surface[:,0],surface[:,k]) for k in (1,2,3)]
        return (x,y,offset+rz*sqrt(max(0,1-(x/rx)**2))+h)

    # Curved bib and double-layered notched lapels follow the same waistcoat cross-sections.
    def panel(mat, side, controls, height):
        rows = []
        for a, b in zip(controls,controls[1:]):
            for f in (0,.25,.5,.75):
                y, inner, outer = (p+(q-p)*f for p,q in zip(a,b))
                rows.append([front(side*(inner+(outer-inner)*i/6),y,height+.006*sin(pi*i/6)) for i in range(7)])
        y, inner, outer = controls[-1]
        rows.append([front(side*(inner+(outer-inner)*i/6),y,height) for i in range(7)])
        body.grid(rows,mat,False,side<0)
        return rows

    for s in (-1,1):
        panel('blouse',s,[(1.519,0,.004),(1.724,0,.123),(1.918,0,.206),(2.048,0,.177),(2.087,0,.139)],.013)
        rows = panel('lapel',s,[(1.498,.001,.007),(1.67,.083,.173),(1.874,.163,.343),
                                (1.899,.174,.274),(1.938,.18,.327),(2.033,.149,.266),(2.081,.135,.163)],.031)
        body.cord('gold',[(row[0][0],row[0][1],row[0][2]+.005) for row in rows],.005,1)
        body.cord('piping',[(row[-1][0],row[-1][1],row[-1][2]+.003) for row in rows],.003,1)
        # Fine silk pick-stitches inset from the rolled lapel edge.
        for a,b in zip(rows[2::2],rows[3::2]):
            body.cord('silk',[(r[1][0],r[1][1],r[1][2]+.003) for r in (a,b)],.0028,1)
        collar = panel('cuff',s,[(1.891,.152,.154),(1.978,.047,.213),(2.06,.043,.176),(2.096,.094,.141)],.047)
        body.cord('blouse',[(row[-1][0],row[-1][1],row[-1][2]+.005) for row in collar],.008)
        for k in range(6):
            x,y,z = collar[k+1][-1]
            body.ball('blouse',(x,y,z+.004),(.021,.017,.01),8,5,s*.51)
        # Princess seams, angled welt pocket and narrow piping.
        body.cord('lapel',[front(s*x,y,.002) for x,y in [(.317,1.83),(.265,1.61),(.205,1.35),(.254,1.032),(.299,.91)]],.005)
        pocket = [front(s*x,y,.013) for x,y in [(.174,1.15),(.254,1.178),(.369,1.21)]]
        body.cord('lapel',pocket,.018,4)
        body.cord('gold',[(x,y+.012,z+.012) for x,y,z in pocket],.004,4)
        body.cord('silk',[(x,y-.015,z+.009) for x,y,z in pocket],.004,3)
        # Folded silk bow and two tails pinned beneath its central cabochon.
        body.strand('silk',[(s*.009,1.954,.405,.024),(s*.069,1.96,.4,.047),(s*.151,1.973,.382,.086),
                           (s*.194,1.972,.359,.068),(s*.213,1.969,.352,.004)],.55,steps=3,n=12,front=True)
        body.cord('ribbon',[(s*.017,1.953,.42),(s*.089,1.956,.43),(s*.139,1.961,.41)],.004)
        body.strand('silk',[(s*.016,1.937,.407,.026),(s*.051,1.868,.409,.033),
                            (s*.084,1.788 if style=='sakura' else 1.817,.397,.027)],.28,front=True)
        body.cord('gold',[(s*.049,1.987,.419),(s*.109,2.016,.411),(s*.164,2.038,.395)],.004,3)
    body.bezel((0,1.943,.433),.056,'gem',20)
    body.ball('gem',(0,1.943,.458),(.032,.045,.012),12,6)
    body.ball('pearl',(-.01,1.957,.47),(.006,.009,.004),8,5)
    for y in (1.442,1.289,1.136,.983):
        x,y,z = front(0,y,.014)
        body.bezel((x,y,z),.025,'lapel',12)
    body.cord('gold',[front(x,1.77,.026) for x in (.24,.273,.31,.35)],.017,3)
    body.cord('vest',[front(x,1.77,.044) for x in (.254,.29,.327)],.005,3)
    body.ball('gem',front(.231,1.77,.043),(.014,.014,.011))
    for y,h,mat in [(1.027,.017,'lapel'),(.958,.031,'lapel'),(.944,.007,'gold')]:
        lathe(mat,[(yy,*[np.interp(yy,surface[:,0],surface[:,k])+.006 for k in (1,2)],.009) for yy in (y-h,y+h)],40)
    # A's padded waistcoat: one continuous slope from the collar to the sleeve.
    fitted = []
    for x,y,z in body.verts:
        rx = np.interp(y,[.9,1.28,1.51,1.82,1.95,2.06,2.2],[.73,.76,.72,.627,.62,.65,.85])
        if y>1.75 and z>.376:  # Preserve the lobes of the little bow above the V opening.
            rx += .11*min(1,(z-.376)/.023)
        rz = np.interp(y,[.9,1.51,1.94,2.125],[.83,.77,.71,.69])
        fitted.append((x*rx,WAIST+(CHIN+.015-WAIST)*(y-.9)/1.19,z*rz))
    body.verts = fitted
    body.finish()


def skirt_and_shoes(root):
    suit = Batch(root,'Pleats')
    # A rounded petticoat, pressed flutes and two contrasting hem bands.
    def hem(y,radius,flute):
        ring = []
        for i in range(18):
            for arc,fold in ((0,-.61),(.19,-.89),(.31,.75),(.71,1),(.94,.32)):
                a = (i+arc)*TAU/18+.068*(y-.6)
                r = radius + flute*fold
                ring.append((r*sin(a),y+.29*flute*sin(3*a),r*.73*cos(a)))
        return ring
    suit.grid([hem(*row) for row in [(.569,.51,.025),(.604,.516,.029),(.65,.509,.031),(.73,.48,.026),
               (.807,.421,.02),(.874,.353,.011),(.929,.325,.005)]],'vest')
    suit.grid([hem(.563,.512,.026),hem(.595,.52,.029)],'lapel')
    suit.grid([hem(.603,.521,.029),hem(.615,.521,.03)],'gold')
    suit.grid([hem(.568,.51,.025),hem(.556,.472,.023),hem(.549,.438,.019),hem(.593,.397,.018)],'cuff',reverse=True)
    suit.grid([hem(.871,.356,.006),hem(.923,.33,.004),hem(.945,.322,.003)],'lapel')
    leg_start = len(suit.verts)
    for s in (-1,1):
        # Short opaque tights and plump Mary Janes with inset straps and heart-like gold clasps.
        x = .145*s
        suit.strand('hosiery',[(x,.735,0,.106),(x,.58,.003,.127),(x,.449,.012,.119),
                               (x,.331,.012,.104),(x,.226,.009,.092),(x,.104,.012,.085)],1.04,steps=3,n=16)
        rows = []
        for y,rx,rz,z in [(0,.097,.125,.063),(.012,.122,.163,.064),(.041,.131,.174,.063),
                          (.096,.133,.177,.063),(.139,.119,.15,.046),(.154,.092,.122,.025)]:
            rows.append([(x+rx*sin(i*TAU/20),y,z+rz*cos(i*TAU/20)) for i in range(20)])
        suit.grid(rows,'heel')
        suit.grid([[(x+.133*sin(i*TAU/20),y,.063+.177*cos(i*TAU/20)) for i in range(20)] for y in (.024,.035)],'lapel')
        suit.ball('heel',(x,.112,.114),(.123,.061,.119),16,8)
        suit.strand('lapel',[(x-.117,.096,.036,.019),(x-.092,.153,.052,.023),(x,.179,.081,.026),
                             (x+.092,.153,.052,.023),(x+.117,.096,.036,.019)],.65,front=True,steps=3,n=8)
        suit.bezel((x+s*.087,.156,.099),.022,'gem',12)
        suit.cord('piping',[(x-.082,.16,.068),(x,.184,.101),(x+.082,.16,.068)],.003,4)
    def fit(i,x,y,z):
        if i >= leg_start:
            # Give the rounded toe extra depth and lift its strap with the instep.
            # Blend back to the original leg width above the shoe, keeping the sole at zero.
            shoe = np.clip((.33-y)/.12,0.,1.)
            height = np.interp(y,[0,.2,.55,.735],[0,.211,HEM,HEM+.15])
            return x*(1.068+.04*shoe),height,z*(1.06+.09*shoe)
        return x*.967,HEM+(y-.55)*(WAIST-HEM)/.35,z*.967
    suit.verts = [fit(i,*p) for i,p in enumerate(suit.verts)]
    suit.finish()


def arm(root,s):
    side = 'right' if s>0 else 'left'
    # At the shoulder plane the two outer sleeve edges are exactly 0.80 apart.
    r,reach,rad = .097,ARM_DROP,ARM_ANGLE
    shoulder = pivot(side+'Arm',root,(s*(.4-r),CHIN-.114,.007))
    sleeve = Batch(shoulder,side+'Sleeve')
    controls = [(-.135,.125,.001,.001),(-.106,.107,.052,.062),(-.063,.074,.089,.086),
                (-.032,.042,r,.094),(0,0,r,.094),(.066*tan(rad),-.066,r*.98,.09),
                (.18*tan(rad),-.18,r*.91,.082),((reach-.04)*tan(rad),-reach+.04,r*.84,.076),
                (reach*tan(rad),-reach,r*.8,.073)]
    # Horizontal shoulder sections gradually rotate to meet the cuff without a ball cap.
    rows = []
    for off,y,rx,rz in smooth(controls,4):
        k = max(0,min(1,(-y-.09)/(reach-.135)))
        rows.append([(s*off+rx*sin(i*TAU/20)*(1-k*(1-cos(rad))),
                      y+s*rx*sin(i*TAU/20)*k*sin(rad),.055*k+rz*cos(i*TAU/20)) for i in range(20)])
    sleeve.grid(rows,'blouse',reverse=True)
    sleeve.finish()
    hand = pivot('wrist' if s>0 else 'wrist_L',shoulder,(s*reach*tan(rad),-reach,.055))
    glove = Batch(hand,side+'Glove')
    # Right-hand release point in wrist space: (.095, -.164545, .018).
    def along(t):
        return s*t*sin(rad),-t*cos(rad),0
    for mat,low,high,radius in [('lapel',-.063,-.018,.089),('gold',-.057,-.051,.091),
                                ('gold',-.028,-.022,.091),('cuff',-.019,.02,.088)]:
        glove.strand(mat,[(*along(low),.001),(*along(low),radius),(*along(high),radius),
                          (*along(high),.001)],.98,steps=1,n=20)
    glove.bezel((*along(-.04)[:2],.087),.015,'pearl',12)
    glove.ball('blouse',along(.085),(.085,.105,.081),20,12,s*rad)
    glove.ball('blouse',(-s*.028,-.07,.029),(.033,.05,.041),14,8,s*rad*.69)
    glove.finish()


def preview(style):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.resolution_x, scene.render.resolution_y = 1640, 1320
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.filepath = str(PREVIEWS / f'dealer-{style}.png')
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.exposure = -.54
    scene.world = bpy.data.worlds.new('Neutral studio')
    # Same neutral fill and softboxes as the approved orthographic comparison.
    world = scene.world.node_tree
    if world is None:
        scene.world.use_nodes = True
        world = scene.world.node_tree
    blend = world.nodes.new('ShaderNodeMixRGB')
    blend.inputs[1].default_value = (.49*.63,.51*.63,.545*.63,1)
    blend.inputs[2].default_value = (.92,.92,.92,1)
    rays = world.nodes.new('ShaderNodeLightPath')
    world.links.new(rays.outputs['Is Camera Ray'],blend.inputs[0])
    world.links.new(blend.outputs[0],world.nodes.get('Background').inputs['Color'])

    def aim(obj, p, target):
        bpy.context.collection.objects.link(obj)
        obj.location = xyz(p)
        obj.rotation_euler = (Vector(xyz(target))-obj.location).to_track_quat('-Z','Y').to_euler()

    cam = bpy.data.cameras.new('Portrait lens')
    cam.type = 'ORTHO'
    scene.camera = bpy.data.objects.new('Lookbook',cam)
    aim(scene.camera,(0,HEIGHT/2,10),(0,HEIGHT/2,0))
    for name,pos,energy,size,color in [('Key',(-3.2,5,4.55),340,4.0,(1,.945,.89)),
                                       ('Fill',(3.4,3.2,3.7),172,3.6,(.85,.92,1)),
                                       ('Edge',(1.15,4.1,-2.6),300,2.8,(.82,.96,1)),
                                       ('Bounce',(0,.38,3.6),54,3.3,(1,.85,.76))]:
        light = bpy.data.lights.new(name,'AREA')
        light.energy, light.shape, light.size, light.color = energy,'DISK',size,color
        aim(bpy.data.objects.new(name,light),(pos[0],pos[1]+LEG_LIFT,pos[2]),(0,1.5+LEG_LIFT,0))
    # Render the portrait and full silhouette independently. One camera alone would either
    # crop the hair bows or let the large portrait's swinging tails overlap the full figure.
    panels = []
    for width,scale,center,yaw in [(820,2.52,1.535+LEG_LIFT,.032),(820,3.94,HEIGHT/2,0)]:
        scene.render.resolution_x = width
        cam.ortho_scale = scale
        scene.camera.location = xyz((0,center,10))
        bpy.data.objects['bodyGroup'].rotation_euler.z = yaw
        bpy.ops.render.render(write_still=True)
        image = bpy.data.images.load(scene.render.filepath,check_existing=False)
        panel = np.empty((1320,width,4),dtype=np.float32)
        image.pixels.foreach_get(panel.ravel())
        panels.append(panel)
        bpy.data.images.remove(image)
    sheet = bpy.data.images.new('Dealer lookbook',width=1640,height=1320,alpha=False)
    sheet.pixels.foreach_set(np.concatenate(panels,axis=1).ravel())
    sheet.filepath_raw = scene.render.filepath
    sheet.file_format = 'PNG'
    sheet.save()
    print(f'LOOKBOOK {sheet.filepath_raw} (1640 x 1320)',flush=True)


def build(style, render):
    global MATERIALS
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATERIALS = palette(style)
    body = pivot('bodyGroup')
    head = pivot('headGroup',body,(0,HEAD_Y,.034))
    head_sculpt(head,style)
    crown(head,style)
    uniform(body,style)
    skirt_and_shoes(body)
    for s in (1,-1):
        hanging_hair(head,style,s)
        arm(body,s)
    path = MODELS / f'dealer-{style}.glb'
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', export_yup=True, export_apply=True,
                             export_materials='EXPORT', export_animations=False, export_image_format='AUTO')
    data = path.read_bytes()
    doc = json.loads(data[20:20 + struct.unpack_from('<I',data,12)[0]])
    tris = sum(doc['accessors'][p['indices']]['count']//3 for m in doc['meshes'] for p in m['primitives'])
    names = [node['name'] for node in doc['nodes']]
    assert set(['bodyGroup','headGroup','leftArm','rightArm','wrist','wrist_L','sway_L','sway_R','face','blinkFace','Pleats']) <= set(names)
    assert len(doc['images']) == 2 and all('bufferView' in img for img in doc['images'])
    assert 36000 <= tris <= 56000, tris
    for img in doc['images']:
        view = doc['bufferViews'][img['bufferView']]
        start = 28 + struct.unpack_from('<I',data,12)[0] + view.get('byteOffset',0)
        assert data[start:start+4] == b'\x89PNG' and struct.unpack_from('>II',data,start+16) == (1024,1024)
    def points(name):
        obj = bpy.data.objects[name]
        return np.array([tuple(obj.matrix_world @ v.co) for v in obj.data.vertices])

    all_points = np.vstack([points(o.name) for o in body.children_recursive if o.type=='MESH'])
    skull = np.vstack([points('Coiffure'),points('face')])
    arms = np.vstack([points('leftSleeve'),points('rightSleeve')])
    plane = bpy.data.objects['rightArm'].matrix_world.translation.z
    shoulder = np.ptp(arms[abs(arms[:,2]-plane)<1e-6,0])
    width = np.ptp(skull[:,0])
    height = np.ptp(all_points[:,2])
    heads = height/np.ptp(skull[:,2])
    wrist = bpy.data.objects['wrist'].location
    angle = degrees(atan2(wrist.x,-wrist.z))
    assert abs(all_points[:,2].min()) < .0001 and abs(height-HEIGHT) < .0001
    assert abs(width-HEAD_WIDTH) < .0001 and abs(shoulder-.8) < .0001
    assert abs(heads-HEIGHT/HEAD_HEIGHT) < .0001 and abs(angle-30) < .0001
    assert abs(plane-1.339) < .0001 and abs(wrist.x-.217661) < .0001
    assert abs(wrist.z+.377) < .0001 and abs(wrist.y+.055) < .0001
    print(f'FIT {style} shoulder={shoulder:.6f} head={width:.6f} ratio={shoulder/width:.6f} '
          f'height={height:.6f} heads={heads:.6f} angle={angle:.5f}',flush=True)
    print(f'EXPORTED {path} | {len(data)} bytes | {tris} tris | {len(names)} nodes {names}',flush=True)
    if render:
        preview(style)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    MODELS.mkdir(exist_ok=True,parents=True)
    PREVIEWS.mkdir(exist_ok=True,parents=True)
    for key in ([arg for arg in args if arg in STYLES] or STYLES):
        build(key, '--no-preview' not in args)
