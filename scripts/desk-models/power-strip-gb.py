import math
import os
import sys

import bpy
from mathutils import Matrix


ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUTPUT = os.path.join(ROOT, "public", "desk", "models", "power-strip-gb.glb")
BOX_MESHES = {}
CYLINDER_MESHES = {}


def activate(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def linear_color(value):
    value = value / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def material(name, color, roughness=0.6, metallic=0.0, emission=None, emission_strength=0.0, coat=0.0):
    rgb = tuple(linear_color(int(color[index:index + 2], 16)) for index in (1, 3, 5))
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in shader.inputs:
        shader.inputs["Coat Weight"].default_value = coat
    if emission:
        glow = tuple(linear_color(int(emission[index:index + 2], 16)) for index in (1, 3, 5))
        if "Emission Color" in shader.inputs:
            shader.inputs["Emission Color"].default_value = (*glow, 1)
        if "Emission Strength" in shader.inputs:
            shader.inputs["Emission Strength"].default_value = emission_strength
    return mat


def share_mesh(obj, cache, key):
    if key in cache:
        previous = obj.data
        obj.data = cache[key]
        if previous.users == 0:
            bpy.data.meshes.remove(previous)
    else:
        cache[key] = obj.data


def make_cube(name, dimensions, location=(0, 0, 0), mat=None, bevel=0.0, segments=4, rotation=(0, 0, 0), cache=False):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    obj.rotation_euler = rotation
    activate(obj)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if mat:
        obj.data.materials.append(mat)
    if bevel > 0:
        modifier = obj.modifiers.new("Soft molded radii", "BEVEL")
        modifier.width = bevel
        modifier.segments = segments
        modifier.limit_method = "NONE"
        modifier.harden_normals = True
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    if cache:
        key = (tuple(round(value, 6) for value in dimensions), round(bevel, 6), segments, mat.name if mat else None, tuple(round(value, 4) for value in rotation))
        share_mesh(obj, BOX_MESHES, key)
    return obj


def add_child(obj, parent, location=(0, 0, 0), rotation=(0, 0, 0)):
    obj.parent = parent
    obj.matrix_parent_inverse = Matrix.Identity(4)
    obj.location = location
    obj.rotation_euler = rotation
    return obj


def empty(name, location, parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.empty_display_type = "PLAIN_AXES"
    obj.location = location
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = Matrix.Identity(4)
        obj.location = location
    return obj


def apply_boolean(target, cutter):
    activate(target)
    modifier = target.modifiers.new("Molded cavity", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.solver = "EXACT"
    modifier.object = cutter
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(cutter, do_unlink=True)


def slot_cutter(name, x, y, z, length, width, depth, angle):
    return make_cube(
        name,
        (length, width, depth),
        (x, y, z),
        bevel=min(width * 0.42, 0.00072),
        segments=1,
        rotation=(0, 0, angle),
    )


def add_cylinder(name, radius, depth, location, mat, rotation=(0, 0, 0), vertices=32, bevel=0.0, cache=False):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = rotation
    if mat:
        obj.data.materials.append(mat)
    if bevel > 0:
        modifier = obj.modifiers.new("Edge easing", "BEVEL")
        modifier.width = bevel
        modifier.segments = 3
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    if cache:
        key = (round(radius, 6), round(depth, 6), vertices, round(bevel, 6), mat.name if mat else None)
        share_mesh(obj, CYLINDER_MESHES, key)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def make_boot(parent, name, y, radius, length, mat):
    boot = add_cylinder(
        name,
        radius,
        length,
        (0, y, 0.011),
        mat,
        rotation=(math.pi / 2, 0, 0),
        vertices=24,
        bevel=radius * 0.2,
        cache=True,
    )
    add_child(boot, parent, (0, y, 0.011), (math.pi / 2, 0, 0))
    for index in range(4):
        ring_y = y - length * 0.2 - index * 0.0026
        ring = add_cylinder(
            f"{name}_Rib_{index + 1}",
            radius * 1.04,
            0.0007,
            (0, ring_y, 0.011),
            mat,
            rotation=(math.pi / 2, 0, 0),
            vertices=24,
            cache=True,
        )
        add_child(ring, parent, (0, ring_y, 0.011), (math.pi / 2, 0, 0))


def create_plug(name, cx, face_y, body_size, body_mat, pin_mat, boot_mat):
    root = empty(name, (cx, face_y, 0.0378))
    body = make_cube(f"{name}_MoldedBody", body_size, mat=body_mat, bevel=0.004, segments=3, cache=True)
    add_child(body, root, (0, 0, body_size[2] / 2))
    for index, pin_x in enumerate((-0.00635, 0.00635), 1):
        pin = make_cube(
            f"{name}_FlatPin_{index}",
            (0.0065, 0.0018, 0.009),
            mat=pin_mat,
            bevel=0.0006,
            segments=2,
            cache=True,
        )
        add_child(pin, root, (pin_x, 0, -0.0045))
    make_boot(root, f"{name}_StrainRelief", -0.014, 0.0038, 0.012, boot_mat)
    empty("CableOut_" + name.removeprefix("Plug_"), (0, -0.027, 0.011), root)
    empty("CableTangent_" + name.removeprefix("Plug_"), (0, -0.045, 0.011), root)
    return root


def add_text(name, body, size, location, mat):
    curve = bpy.data.curves.new(name + "Curve", "FONT")
    curve.body = body
    curve.size = size
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    curve.extrude = 0.00008
    obj = bpy.data.objects.new(name, curve)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = location
    obj.data.materials.append(mat)
    activate(obj)
    bpy.ops.object.convert(target="MESH")
    return bpy.context.object


bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
bpy.context.scene.unit_settings.system = "METRIC"

abs_white = material("Glossy warm white ABS", "#ecece8", roughness=0.24, coat=0.22)
panel_gray = material("Recessed outlet panel", "#c5c7c5", roughness=0.62)
socket_dark = material("Deep socket cavity", "#17191a", roughness=0.94)
brass = material("Brushed brass pins", "#c7a35d", roughness=0.34, metallic=0.76)
plug_gray = material("Matte ivory plug polymer", "#e8e7e2", roughness=0.56)
charger_white = material("Charger matte white", "#f3f2ee", roughness=0.5)
rubber_gray = material("Dark gray strain relief", "#777874", roughness=0.84)
switch_gray = material("Switch bezel graphite", "#424542", roughness=0.48)
switch_red = material("Translucent red switch indicator", "#d94338", roughness=0.24, emission="#ff3528", emission_strength=0.45, coat=0.24)
metal_shell = material("USB-C shell brushed aluminum", "#b8bbb9", roughness=0.32, metallic=0.72)
port_dark = material("USB-C port interior", "#17191b", roughness=0.86)
port_tongue = material("USB-C tongue", "#b9bdbb", roughness=0.48, metallic=0.34)
label_ink = material("Laser marked lettering", "#4c4e4d", roughness=0.78)

strip = make_cube("Strip", (0.300, 0.058, 0.038), (0, 0, 0.019), abs_white, bevel=0.008, segments=4)
centers = (-0.081, 0.0, 0.081)
slots_by_outlet = []
for center in centers:
    slots = [
        (center - 0.00635, 0.0127, 0.0065, 0.0018, 0),
        (center + 0.00635, 0.0127, 0.0065, 0.0018, 0),
        (center, -0.020, 0.0065, 0.0018, math.pi / 2),
        (center - 0.009, -0.0065, 0.0065, 0.0018, math.radians(30)),
        (center + 0.009, -0.0065, 0.0065, 0.0018, math.radians(-30)),
    ]
    slots_by_outlet.append(slots)
    pocket = make_cube(
        "OutletPocketCutter",
        (0.072, 0.052, 0.004),
        (center, 0, 0.037),
    )
    apply_boolean(strip, pocket)
    for x, y, length, width, angle in slots:
        apply_boolean(strip, slot_cutter("StripSlotCutter", x, y, 0.0335, length, width, 0.011, angle))

for outlet_index, (center, slots) in enumerate(zip(centers, slots_by_outlet), 1):
    plate = make_cube(
        f"OutletPanel_{outlet_index}",
        (0.068, 0.049, 0.0015),
        (center, 0, 0.0371),
        panel_gray,
        bevel=0.0012,
        segments=2,
    )
    for x, y, length, width, angle in slots:
        apply_boolean(plate, slot_cutter("PanelSlotCutter", x, y, 0.037, length, width, 0.006, angle))
        floor = make_cube(
            f"RecessedContact_{outlet_index}",
            (length * 0.64, width * 0.64, 0.0007),
            (x, y, 0.0271),
            socket_dark,
            bevel=0.00025,
            segments=1,
            rotation=(0, 0, angle),
            cache=True,
        )
        for polygon in floor.data.polygons:
            polygon.use_smooth = True

switch_bezel = make_cube("SwitchBezel", (0.028, 0.034, 0.003), (0.132, 0, 0.039), switch_gray, bevel=0.004, segments=3)
switch = make_cube("RockerSwitch", (0.023, 0.028, 0.004), (0.132, 0, 0.0415), plug_gray, bevel=0.004, segments=3)
switch.rotation_euler[1] = math.radians(-7)
indicator = make_cube("SwitchIndicator", (0.004, 0.009, 0.0012), (0.132, -0.003, 0.0441), switch_red, bevel=0.001, segments=2)
indicator.rotation_euler[1] = math.radians(-7)
add_text("ON_Label", "ON", 0.0048, (0.132, 0.013, 0.041), label_ink)

lamp_plug = create_plug("Plug_lamp", centers[0], 0.0127, (0.026, 0.022, 0.016), plug_gray, brass, rubber_gray)
speaker_plug = create_plug("Plug_speaker", centers[2], 0.0127, (0.026, 0.022, 0.016), plug_gray, brass, rubber_gray)

charger = empty("Charger_laptop", (centers[1], 0.0127, 0.0378))
charger_body = make_cube("ChargerBody", (0.035, 0.027, 0.024), mat=charger_white, bevel=0.004, segments=3)
port_cut = make_cube("USBPortCutter", (0.010, 0.005, 0.004), (0, -0.013, 0), bevel=0.0016, segments=4)
apply_boolean(charger_body, port_cut)
add_child(charger_body, charger, (0, 0, 0.014))
for index, pin_x in enumerate((-0.00635, 0.00635), 1):
    pin = make_cube(
        f"ChargerFlatPin_{index}",
        (0.0065, 0.0018, 0.009),
        mat=brass,
        bevel=0.0006,
        segments=2,
        cache=True,
    )
    add_child(pin, charger, (pin_x, 0, -0.0045))
shell = make_cube("USBC_ReceptacleShell", (0.010, 0.0012, 0.004), mat=metal_shell, bevel=0.0017, segments=2)
add_child(shell, charger, (0, -0.0132, 0.014))
opening = make_cube("USBC_ReceptacleOpening", (0.0084, 0.0006, 0.0026), mat=port_dark, bevel=0.0011, segments=2)
add_child(opening, charger, (0, -0.014, 0.014))
tongue = make_cube("USBC_ReceptacleTongue", (0.0057, 0.0004, 0.00065), mat=port_tongue, bevel=0.00025, segments=2)
add_child(tongue, charger, (0, -0.01435, 0.014))
male_shell = make_cube("USBC_MaleShell", (0.0082, 0.0021, 0.0025), mat=metal_shell, bevel=0.001, segments=2)
add_child(male_shell, charger, (0, -0.0152, 0.014))
male_tongue = make_cube("USBC_MaleTongue", (0.0055, 0.0018, 0.00055), mat=port_dark, bevel=0.0002, segments=2)
add_child(male_tongue, charger, (0, -0.0157, 0.014))
usb_boot = make_cube("USBC_CableBoot", (0.012, 0.012, 0.008), mat=plug_gray, bevel=0.003, segments=3)
add_child(usb_boot, charger, (0, -0.023, 0.014))
for index in range(4):
    rib = make_cube(
        f"USBC_BootRib_{index + 1}",
        (0.0125, 0.0012, 0.0085),
        mat=rubber_gray,
        bevel=0.00055,
        segments=2,
        cache=True,
    )
    add_child(rib, charger, (0, -0.027 - index * 0.002, 0.014))
empty("CableOut_laptop", (0, -0.036, 0.014), charger)
empty("CableTangent_laptop", (0, -0.052, 0.014), charger)

cord_exit = add_cylinder(
    "StripCordStrainRelief",
    0.0065,
    0.022,
    (-0.158, 0, 0.019),
    rubber_gray,
    rotation=(0, math.pi / 2, 0),
    vertices=32,
    bevel=0.001,
    cache=True,
)
for index in range(5):
    rib = add_cylinder(
        f"StripCordRib_{index + 1}",
        0.007,
        0.001,
        (-0.153 - index * 0.0035, 0, 0.019),
        rubber_gray,
        rotation=(0, math.pi / 2, 0),
        vertices=32,
        cache=True,
    )
empty("CableOut_strip", (-0.171, 0, 0.019))
empty("CableTangent_strip", (-0.194, 0, 0.019))

os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
bpy.ops.object.select_all(action="SELECT")
bpy.ops.export_scene.gltf(
    filepath=OUTPUT,
    export_format="GLB",
    export_apply=True,
    export_texcoords=True,
    export_normals=True,
    export_materials="EXPORT",
    export_image_format="AUTO",
    export_draco_mesh_compression_enable=False,
)
print(f"wrote {OUTPUT} ({os.path.getsize(OUTPUT)} bytes)")
