import math
import os

import bpy


ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUTPUT = os.path.join(ROOT, "public", "desk", "models", "round-speaker.glb")


def activate(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def linear_color(value):
    value = value / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def rgba(hex_color):
    return tuple(linear_color(int(hex_color[index:index + 2], 16)) for index in (1, 3, 5)) + (1,)


def simple_material(name, color, roughness=0.7, metallic=0.0, emission=None, strength=0.0, coat=0.0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = rgba(color)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba(color)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in shader.inputs:
        shader.inputs["Coat Weight"].default_value = coat
    if emission:
        shader.inputs["Emission Color"].default_value = rgba(emission)
        shader.inputs["Emission Strength"].default_value = strength
    return mat


def make_fabric_images(size=256):
    base = bpy.data.images.new("Woven grille base color", width=size, height=size, alpha=False)
    normal = bpy.data.images.new("Woven grille normal", width=size, height=size, alpha=False)
    base.colorspace_settings.name = "sRGB"
    normal.colorspace_settings.name = "Non-Color"
    height = [0.0] * (size * size)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        py = y % 8
        for x in range(size):
            px = x % 8
            if px in (0, 1):
                shade = 0.47 + (0.06 if (y // 8) % 2 else 0.0)
                h = 0.72
            elif py in (0, 1):
                shade = 0.55 + (0.08 if (x // 8) % 2 else 0.0)
                h = 0.78
            elif px == 4 and py == 4:
                shade = 0.18
                h = 0.12
            else:
                shade = 0.35 + 0.07 * ((x * 17 + y * 31) % 5) / 4
                h = 0.32
            index = y * size + x
            height[index] = h
            pixels[index * 4:index * 4 + 4] = [shade, shade * 1.015, shade * 1.01, 1.0]
    base.pixels.foreach_set(pixels)
    base.pack()

    normal_pixels = [0.0] * (size * size * 4)
    for y in range(size):
        for x in range(size):
            left = height[y * size + (x - 1) % size]
            right = height[y * size + (x + 1) % size]
            down = height[((y - 1) % size) * size + x]
            up = height[((y + 1) % size) * size + x]
            nx = -(right - left) * 0.65
            ny = -(up - down) * 0.65
            nz = 1.0
            length = math.sqrt(nx * nx + ny * ny + nz * nz)
            index = (y * size + x) * 4
            normal_pixels[index:index + 4] = [
                nx / length * 0.5 + 0.5,
                ny / length * 0.5 + 0.5,
                nz / length * 0.5 + 0.5,
                1.0,
            ]
    normal.pixels.foreach_set(normal_pixels)
    normal.pack()
    return base, normal


def create_fabric_material():
    base_image, normal_image = make_fabric_images()
    mat = bpy.data.materials.new("Dark woven acoustic fabric")
    mat.diffuse_color = (0.13, 0.14, 0.13, 1)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = 0.94

    base_texture = nodes.new("ShaderNodeTexImage")
    base_texture.name = "Fine fabric weave"
    base_texture.image = base_image
    base_texture.extension = "REPEAT"
    links.new(base_texture.outputs["Color"], shader.inputs["Base Color"])

    normal_texture = nodes.new("ShaderNodeTexImage")
    normal_texture.name = "Fabric thread relief"
    normal_texture.image = normal_image
    normal_texture.extension = "REPEAT"
    normal_map = nodes.new("ShaderNodeNormalMap")
    normal_map.inputs["Strength"].default_value = 0.62
    links.new(normal_texture.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], shader.inputs["Normal"])
    return mat


def add_mesh(name, vertices, faces):
    data = bpy.data.meshes.new(name + "Mesh")
    data.from_pydata(vertices, [], faces)
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def make_empty(name, location):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.empty_display_type = "PLAIN_AXES"
    obj.location = location
    return obj


def smooth_profile(points, subdivisions=5):
    output = []
    for index in range(len(points) - 1):
        p0 = points[max(0, index - 1)]
        p1 = points[index]
        p2 = points[index + 1]
        p3 = points[min(len(points) - 1, index + 2)]
        for step in range(subdivisions):
            t = step / subdivisions
            t2 = t * t
            t3 = t2 * t
            values = []
            for axis in range(2):
                values.append(
                    0.5
                    * (
                        2 * p1[axis]
                        + (-p0[axis] + p2[axis]) * t
                        + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t2
                        + (-p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis]) * t3
                    )
                )
            output.append(tuple(values))
    output.append(points[-1])
    return output


def create_speaker_body(fabric):
    profile = smooth_profile(
        [
            (0.030, 0.004),
            (0.039, 0.008),
            (0.046, 0.019),
            (0.049, 0.034),
            (0.049, 0.050),
            (0.046, 0.064),
            (0.039, 0.075),
            (0.031, 0.081),
        ],
        subdivisions=4,
    )
    radial_segments = 48
    vertices = []
    faces = []
    for ring_index, (radius, z) in enumerate(profile):
        for segment in range(radial_segments):
            angle = 2 * math.pi * segment / radial_segments
            vertices.append((radius * math.cos(angle), radius * math.sin(angle), z))
    for ring_index in range(len(profile) - 1):
        for segment in range(radial_segments):
            next_segment = (segment + 1) % radial_segments
            a = ring_index * radial_segments + segment
            b = ring_index * radial_segments + next_segment
            c = (ring_index + 1) * radial_segments + next_segment
            d = (ring_index + 1) * radial_segments + segment
            faces.append((a, b, c, d))
    obj = add_mesh("SpeakerBody", vertices, faces)
    uv_layer = obj.data.uv_layers.new(name="FabricUV")
    ring_count = len(profile)
    for polygon in obj.data.polygons:
        ring_index = polygon.index // radial_segments
        segment = polygon.index % radial_segments
        u0 = segment / radial_segments
        u1 = (segment + 1) / radial_segments
        v0 = ring_index / (ring_count - 1)
        v1 = (ring_index + 1) / (ring_count - 1)
        coords = ((u0, v0), (u1, v0), (u1, v1), (u0, v1))
        for loop_index, uv in zip(polygon.loop_indices, coords):
            uv_layer.data[loop_index].uv = uv
        polygon.use_smooth = True
    obj.data.materials.append(fabric)
    return obj


def make_cube(name, dimensions, location, mat, bevel=0.0, segments=3):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    activate(obj)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if mat:
        obj.data.materials.append(mat)
    if bevel:
        modifier = obj.modifiers.new("Soft edges", "BEVEL")
        modifier.width = bevel
        modifier.segments = segments
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    return obj


def make_cylinder(name, radius, depth, location, mat, vertices=32, bevel=0.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    if mat:
        obj.data.materials.append(mat)
    if bevel:
        modifier = obj.modifiers.new("Soft circular edge", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def add_plus_minus(top_mat):
    plus_h = make_cube("PlusIcon_H", (0.0052, 0.00055, 0.00028), (-0.019, -0.018, 0.08225), top_mat, bevel=0.0002, segments=2)
    plus_v = make_cube("PlusIcon_V", (0.00055, 0.0052, 0.00028), (-0.019, -0.018, 0.08225), top_mat, bevel=0.0002, segments=2)
    minus = make_cube("MinusIcon", (0.0052, 0.00055, 0.00028), (0.019, -0.018, 0.08225), top_mat, bevel=0.0002, segments=2)
    return plus_h, plus_v, minus


bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
bpy.context.scene.unit_settings.system = "METRIC"

fabric = create_fabric_material()
top_glass = simple_material("Smoked touch glass", "#242528", roughness=0.22, metallic=0.12, coat=0.5)
rubber = simple_material("Non-slip rubber foot", "#202222", roughness=0.92)
edge_material = simple_material("Anodized dark trim", "#3d4040", roughness=0.48, metallic=0.36)
led_material = simple_material("Speaker LED emissive ring", "#8ad7ff", roughness=0.28, metallic=0.04, emission="#82d5ff", strength=0.25)
port_material = simple_material("Rear cable socket dark recess", "#111315", roughness=0.82)
metal = simple_material("Cable socket metal rim", "#7d817f", roughness=0.36, metallic=0.72)

body = create_speaker_body(fabric)

foot = make_cylinder("RubberFoot", 0.038, 0.004, (0, 0, 0.002), rubber, vertices=32, bevel=0.001)
foot_seam = make_cylinder("FootUpperSeam", 0.0385, 0.0012, (0, 0, 0.0042), edge_material, vertices=32, bevel=0.00035)

top = make_cylinder("SpeakerTop", 0.032, 0.0022, (0, 0, 0.0808), top_glass, vertices=32, bevel=0.0007)
top_trim = make_cylinder("SpeakerTopTrim", 0.0332, 0.0011, (0, 0, 0.0795), edge_material, vertices=32, bevel=0.00035)
bpy.ops.mesh.primitive_torus_add(
    major_radius=0.0118,
    minor_radius=0.0008,
    major_segments=36,
    minor_segments=6,
    location=(0, 0, 0.0825),
)
led = bpy.context.object
led.name = "SpeakerLED"
led.data.materials.append(led_material)
for polygon in led.data.polygons:
    polygon.use_smooth = True
add_plus_minus(top_glass)

rear_rim = make_cylinder(
    "SpeakerCableSocketRim",
    0.0042,
    0.0014,
    (0, 0.047, 0.018),
    metal,
    vertices=24,
    bevel=0.00045,
)
rear_rim.rotation_euler[0] = math.pi / 2
rear_recess = make_cylinder(
    "SpeakerCableSocket",
    0.0032,
    0.0012,
    (0, 0.048, 0.018),
    port_material,
    vertices=24,
    bevel=0.0003,
)
rear_recess.rotation_euler[0] = math.pi / 2
boot = make_cylinder(
    "SpeakerCableStrainRelief",
    0.0037,
    0.012,
    (0, 0.0545, 0.018),
    rubber,
    vertices=16,
    bevel=0.0005,
)
boot.rotation_euler[0] = math.pi / 2
for index in range(4):
    rib = make_cylinder(
        f"SpeakerCableBootRib_{index + 1}",
        0.004,
        0.00065,
        (0, 0.050 + index * 0.0028, 0.018),
        rubber,
        vertices=16,
    )
    rib.rotation_euler[0] = math.pi / 2

make_empty("CableIn_speaker", (0, 0.061, 0.018))
make_empty("CableTangent_speaker", (0, 0.078, 0.018))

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
