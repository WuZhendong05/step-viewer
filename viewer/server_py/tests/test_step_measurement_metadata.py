from __future__ import annotations

import math
import unittest
from pathlib import Path

try:
    from cadgen._internal import step_scene
    HAS_OCP = True
except Exception:
    step_scene = None
    HAS_OCP = False


REPO_ROOT = Path(__file__).resolve().parents[3]


def _find_sample_step() -> Path | None:
    for folder in (REPO_ROOT / "step", REPO_ROOT / "samples"):
        if not folder.is_dir():
            continue
        for candidate in sorted(folder.iterdir()):
            if candidate.is_file() and candidate.suffix.lower() in {".step", ".stp"}:
                return candidate
    return None


@unittest.skipUnless(HAS_OCP, "OCP is required for cadgen step_scene tests")
class TestStepMeasurementMetadata(unittest.TestCase):
    def test_transform_param_dict_transforms_measurement_points(self) -> None:
        # 绕 Z 旋转 90° 并平移 (10, 20, 30)
        transform = (
            0.0, -1.0, 0.0, 10.0,
            1.0, 0.0, 0.0, 20.0,
            0.0, 0.0, 1.0, 30.0,
            0.0, 0.0, 0.0, 1.0,
        )
        params = {
            "origin": [1.0, 0.0, 0.0],
            "axis": [1.0, 0.0, 0.0],
            "startPoint": [2.0, 0.0, 0.0],
            "endPoint": [2.0, 4.0, 0.0],
            "midPoint": [2.0, 2.0, 0.0],
            "apex": [0.0, 0.0, 5.0],
            "axialMin": -5.0,
            "axialMax": 15.0,
            "arcAngleDeg": 90.0,
        }
        transformed = step_scene._transform_param_dict(params, transform, 6)
        self.assertEqual(transformed["origin"], [10.0, 21.0, 30.0])
        self.assertEqual(transformed["axis"], [0.0, 1.0, 0.0])
        self.assertEqual(transformed["startPoint"], [10.0, 22.0, 30.0])
        self.assertEqual(transformed["endPoint"], [6.0, 22.0, 30.0])
        self.assertEqual(transformed["midPoint"], [8.0, 22.0, 30.0])
        self.assertEqual(transformed["apex"], [10.0, 20.0, 35.0])
        self.assertEqual(transformed["axialMin"], -5.0)
        self.assertEqual(transformed["axialMax"], 15.0)
        self.assertEqual(transformed["arcAngleDeg"], 90.0)

    def test_cylinder_axial_extents(self) -> None:
        extents = step_scene._cylinder_axial_extents(
            origin=[0.0, 0.0, 10.0],
            axis=[0.0, 0.0, 1.0],
            nodes=[[5.0, 0.0, 10.0], [5.0, 0.0, 35.0], [-5.0, 0.0, 22.0]],
            bbox={},
            digits=6,
        )
        self.assertEqual(extents, (0.0, 25.0, True))

        # 无三角化节点退化到 bbox 8 角时，必须标记 axialExact=False
        bbox_extents = step_scene._cylinder_axial_extents(
            origin=[0.0, 0.0, 0.0],
            axis=[math.sqrt(0.5), math.sqrt(0.5), 0.0],
            nodes=[],
            bbox={"min": [-7.071068, -7.071068, -10.0], "max": [21.213203, 21.213203, 10.0]},
            digits=6,
        )
        self.assertIsNotNone(bbox_extents)
        self.assertFalse(bbox_extents[2])

    def test_exact_face_area_uses_analytic_area_for_plane_with_hole(self) -> None:
        from OCP.BRepAdaptor import BRepAdaptor_Surface
        from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
        from OCP.TopAbs import TopAbs_FACE
        from OCP.TopExp import TopExp_Explorer
        from OCP.TopoDS import TopoDS
        from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
        from cadgen._internal.package_freshness import ASSEMBLY_PACKAGE_SCHEMA_VERSION

        self.assertGreaterEqual(ASSEMBLY_PACKAGE_SCHEMA_VERSION, 3)

        box = BRepPrimAPI_MakeBox(40.0, 40.0, 10.0).Shape()
        hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20.0, 20.0, -5.0), gp_Dir(0.0, 0.0, 1.0)), 10.0, 20.0).Shape()
        plate = BRepAlgoAPI_Cut(box, hole).Shape()
        BRepMesh_IncrementalMesh(plate, 0.5, False, 0.5)

        expected_top_area = (40.0 * 40.0) - (math.pi * 10.0 * 10.0)
        matched_top = False
        exp = TopExp_Explorer(plate, TopAbs_FACE)
        while exp.More():
            face = TopoDS.Face_s(exp.Current())
            surf = BRepAdaptor_Surface(face, True)
            if step_scene._enum_name(surf.GetType(), "GeomAbs_") == "plane":
                geom = step_scene._extract_face_geometry(face)
                if abs(geom["center"][2] - 10.0) < 1e-3:
                    matched_top = True
                    exact_area = step_scene._exact_face_area(face, "plane", geom["area"])
                    self.assertAlmostEqual(exact_area, expected_top_area, places=4)
            exp.Next()
        self.assertTrue(matched_top)

    def test_real_step_emits_measurement_fields(self) -> None:
        sample = _find_sample_step()
        if sample is None:
            self.skipTest("No sample STEP file available")
        scene = step_scene.load_step_scene(sample)
        bundle = step_scene.extract_selectors_from_scene(scene)
        manifest = bundle.manifest
        face_cols = manifest["tables"]["faceColumns"]
        edge_cols = manifest["tables"]["edgeColumns"]
        f_type_idx = face_cols.index("surfaceType")
        f_params_idx = face_cols.index("params")
        e_type_idx = edge_cols.index("curveType")
        e_len_idx = edge_cols.index("length")
        e_params_idx = edge_cols.index("params")

        saw_endpoints = False
        saw_circle_arc = False
        saw_line_edge = False
        for row in manifest["edges"]:
            curve_type = row[e_type_idx]
            self.assertNotIn(
                curve_type,
                {"plane", "cylinder", "cone", "sphere", "torus"},
                f"Edge curveType must not be poisoned by surface enum cache: {curve_type}",
            )
            params = row[e_params_idx] or {}
            if "startPoint" in params and "endPoint" in params and "midPoint" in params:
                saw_endpoints = True
            if curve_type == "line" and "origin" in params and "direction" in params:
                saw_line_edge = True
            if curve_type == "circle" and "radius" in params and "center" in params and "arcAngleDeg" in params:
                saw_circle_arc = True
                expected_len = float(params["radius"]) * math.radians(float(params["arcAngleDeg"]))
                self.assertAlmostEqual(float(row[e_len_idx]), expected_len, places=4)
        self.assertTrue(saw_endpoints, "Expected edges to include exact startPoint/endPoint/midPoint")
        self.assertTrue(saw_line_edge or saw_circle_arc, "Expected analytic line/circle edge params")
        if any(row[e_type_idx] == "circle" for row in manifest["edges"]):
            self.assertTrue(saw_circle_arc, "Expected circle edges to include center, radius, and arcAngleDeg")

        cyl_rows = [row for row in manifest["faces"] if row[f_type_idx] == "cylinder"]
        for row in cyl_rows:
            params = row[f_params_idx] or {}
            self.assertIn("axialMin", params)
            self.assertIn("axialMax", params)
            self.assertIn("axialExact", params)
            self.assertIn("startPoint", params)
            self.assertIn("midPoint", params)
            self.assertIn("endPoint", params)
            self.assertIn("arcAngleDeg", params)
            self.assertIn("isFullCircle", params)
            self.assertGreaterEqual(float(params["axialMax"]), float(params["axialMin"]))

    def test_bearing_block_tags_split_full_holes_and_excludes_corner_arcs(self) -> None:
        from cadgen._internal.package_freshness import ASSEMBLY_PACKAGE_SCHEMA_VERSION

        self.assertGreaterEqual(ASSEMBLY_PACKAGE_SCHEMA_VERSION, 4)
        bearing_step = REPO_ROOT / "step" / "TB62A01-G02-02-1A底部轴承座.STEP"
        if not bearing_step.is_file():
            self.skipTest("Bearing block sample STEP file not present")
        scene = step_scene.load_step_scene(bearing_step)
        bundle = step_scene.extract_selectors_from_scene(scene)
        manifest = bundle.manifest
        f_cols = manifest["tables"]["faceColumns"]
        e_cols = manifest["tables"]["edgeColumns"]
        f_type_i, f_params_i = f_cols.index("surfaceType"), f_cols.index("params")
        e_type_i, e_params_i = e_cols.index("curveType"), e_cols.index("params")

        split_cyls = 0
        corner_cyls = 0
        for row in manifest["faces"]:
            if row[f_type_i] != "cylinder":
                continue
            p = row[f_params_i] or {}
            arc_deg = float(p.get("arcAngleDeg", 0.0))
            if abs(arc_deg - 180.0) < 1.0:
                self.assertTrue(p.get("isSplitFullHole"), f"Expected 180° split hole cylinder to be tagged: {p}")
                split_cyls += 1
            elif arc_deg < 30.0:
                self.assertFalse(bool(p.get("isSplitFullHole")), f"Corner arc must NOT be tagged isSplitFullHole: {p}")
                corner_cyls += 1
        self.assertEqual(split_cyls, 22)
        self.assertEqual(corner_cyls, 4)

        split_edges = 0
        corner_edges = 0
        for row in manifest["edges"]:
            if row[e_type_i] != "circle":
                continue
            p = row[e_params_i] or {}
            if float(p.get("radius", 0.0)) <= 1e-6:
                # 忽略圆锥顶点的零半径退化边
                self.assertFalse(bool(p.get("isSplitFullHole")))
                continue
            arc_deg = float(p.get("arcAngleDeg", 0.0))
            if abs(arc_deg - 180.0) < 1.0:
                self.assertTrue(p.get("isSplitFullHole"), f"Expected 180° split hole rim edge to be tagged: {p}")
                split_edges += 1
            elif arc_deg < 30.0:
                self.assertFalse(bool(p.get("isSplitFullHole")), f"Corner arc edge must NOT be tagged isSplitFullHole: {p}")
                corner_edges += 1
        self.assertEqual(split_edges, 48)
        self.assertEqual(corner_edges, 8)

    def test_obround_slot_semicircles_not_tagged_as_split_full_hole(self) -> None:
        # 构造腰型孔（两端各一个 180° 半圆柱，中心距 30mm，半径 5mm）：不得误标为 isSplitFullHole
        from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
        from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

        plate = BRepPrimAPI_MakeBox(gp_Pnt(-40.0, -20.0, 0.0), 80.0, 40.0, 10.0).Shape()
        c_left = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(-15.0, 0.0, -2.0), gp_Dir(0.0, 0.0, 1.0)), 5.0, 14.0).Shape()
        c_right = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(15.0, 0.0, -2.0), gp_Dir(0.0, 0.0, 1.0)), 5.0, 14.0).Shape()
        mid_box = BRepPrimAPI_MakeBox(gp_Pnt(-15.0, -5.0, -2.0), 30.0, 10.0, 14.0).Shape()
        slot_tool = BRepAlgoAPI_Fuse(BRepAlgoAPI_Fuse(c_left, c_right).Shape(), mid_box).Shape()
        slotted_plate = BRepAlgoAPI_Cut(plate, slot_tool).Shape()

        # 写入临时 STEP 再走完整解析管线（确保与真实 STEP 解析完全一致）
        import tempfile
        from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

        with tempfile.TemporaryDirectory() as tmp:
            step_file = Path(tmp) / "obround_slot.step"
            writer = STEPControl_Writer()
            writer.Transfer(slotted_plate, STEPControl_AsIs)
            writer.Write(str(step_file))
            scene = step_scene.load_step_scene(step_file)
            bundle = step_scene.extract_selectors_from_scene(scene)
            manifest = bundle.manifest
            f_cols = manifest["tables"]["faceColumns"]
            e_cols = manifest["tables"]["edgeColumns"]
            f_type_i, f_params_i = f_cols.index("surfaceType"), f_cols.index("params")
            e_type_i, e_params_i = e_cols.index("curveType"), e_cols.index("params")

            slot_cyls = [
                row[f_params_i]
                for row in manifest["faces"]
                if row[f_type_i] == "cylinder"
            ]
            # 左端 1 片 180° + 右端跨 U=0 缝线拆成 2 片 90°（并集仅 180° < 360°），均不得标为 isSplitFullHole
            self.assertGreaterEqual(len(slot_cyls), 2)
            self.assertAlmostEqual(sum(float(p["arcAngleDeg"]) for p in slot_cyls), 360.0, places=1)
            for p in slot_cyls:
                self.assertFalse(bool(p.get("isSplitFullHole")))

            slot_arcs = [
                row[e_params_i]
                for row in manifest["edges"]
                if row[e_type_i] == "circle" and float((row[e_params_i] or {}).get("radius", 0.0)) > 1e-6
            ]
            self.assertGreaterEqual(len(slot_arcs), 4)
            for p in slot_arcs:
                self.assertFalse(bool(p.get("isSplitFullHole")))

    def test_slanted_split_hole_tagged_while_stacked_cylinders_excluded(self) -> None:
        # 1. 斜切/相贯拆分孔：左右两片 180° 半圆柱共享母线边但轴向区间不同 ([0, 48] vs [0, 52])，仍应识别为拆分整孔
        slanted_faces = [
            {
                "surfaceType": "cylinder",
                "shapeOrdinal": 1,
                "edgeOrdinals": [10, 11, 20],
                "params": {
                    "origin": [0.0, 0.0, 0.0],
                    "axis": [0.0, 0.0, 1.0],
                    "radius": 6.0,
                    "axialMin": 0.0,
                    "axialMax": 48.0,
                    "startPoint": [6.0, 0.0, 24.0],
                    "midPoint": [0.0, 6.0, 24.0],
                    "endPoint": [-6.0, 0.0, 24.0],
                    "arcAngleDeg": 180.0,
                    "isFullCircle": False,
                },
            },
            {
                "surfaceType": "cylinder",
                "shapeOrdinal": 1,
                "edgeOrdinals": [10, 11, 21],
                "params": {
                    "origin": [0.0, 0.0, 0.0],
                    "axis": [0.0, 0.0, 1.0],
                    "radius": 6.0,
                    "axialMin": 0.0,
                    "axialMax": 52.0,
                    "startPoint": [-6.0, 0.0, 26.0],
                    "midPoint": [0.0, -6.0, 26.0],
                    "endPoint": [6.0, 0.0, 26.0],
                    "arcAngleDeg": 180.0,
                    "isFullCircle": False,
                },
            },
        ]
        step_scene._tag_split_full_holes(slanted_faces, [])
        self.assertTrue(slanted_faces[0]["params"].get("isSplitFullHole"))
        self.assertTrue(slanted_faces[1]["params"].get("isSplitFullHole"))

        # 2. 首尾相接串联半圆柱 ([0, 10] 与 [10, 20]) 即使共享中间环边，轴向无重叠，不得误标为拆分整孔
        stacked_faces = [
            {
                "surfaceType": "cylinder",
                "shapeOrdinal": 1,
                "edgeOrdinals": [30, 31],
                "params": {
                    "origin": [0.0, 0.0, 0.0],
                    "axis": [0.0, 0.0, 1.0],
                    "radius": 6.0,
                    "axialMin": 0.0,
                    "axialMax": 10.0,
                    "startPoint": [6.0, 0.0, 5.0],
                    "midPoint": [0.0, 6.0, 5.0],
                    "endPoint": [-6.0, 0.0, 5.0],
                    "arcAngleDeg": 180.0,
                    "isFullCircle": False,
                },
            },
            {
                "surfaceType": "cylinder",
                "shapeOrdinal": 1,
                "edgeOrdinals": [30, 32],
                "params": {
                    "origin": [0.0, 0.0, 0.0],
                    "axis": [0.0, 0.0, 1.0],
                    "radius": 6.0,
                    "axialMin": 10.0,
                    "axialMax": 20.0,
                    "startPoint": [-6.0, 0.0, 15.0],
                    "midPoint": [0.0, -6.0, 15.0],
                    "endPoint": [6.0, 0.0, 15.0],
                    "arcAngleDeg": 180.0,
                    "isFullCircle": False,
                },
            },
        ]
        step_scene._tag_split_full_holes(stacked_faces, [])
        self.assertFalse(bool(stacked_faces[0]["params"].get("isSplitFullHole")))
        self.assertFalse(bool(stacked_faces[1]["params"].get("isSplitFullHole")))


if __name__ == "__main__":
    unittest.main()
