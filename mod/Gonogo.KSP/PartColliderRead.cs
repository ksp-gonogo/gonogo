using System;
using System.Collections.Generic;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// A part's solid shapes for <c>editor.physics</c> and
    /// <c>vessel.flightModel</c>: every collider a solar panel's line to the sun
    /// can stop on, as a convex mesh in the part's frame where it stands now.
    /// </summary>
    internal static class PartColliderRead
    {
        /* A collider mesh with more points than this is sent as the box around it: a convex collider is cooked to 255 points at most, so a larger one is not a solid the game tests as drawn. */
        private const int MostPoints = 1024;

        private static int? sightLayers;

        /* The layers ModuleDeployableSolarPanel.CalculateTrackingLOS casts its ray against. */
        private static int SightLayers() =>
            sightLayers ??= (1 << LayerMask.NameToLayer("PhysicalObjects"))
                | (1 << LayerMask.NameToLayer("TerrainColliders"))
                | (1 << LayerMask.NameToLayer("Local Scenery"))
                | LayerUtil.DefaultEquivalent;

        /// <summary>The raw <c>colliders</c> rows of <paramref name="part"/>, each <c>{ key, positions, triangles }</c>, or null when the part has no model.</summary>
        public static List<object?>? Rows(Part part)
        {
            var model = part.transform.Find("model");
            if (model == null)
            {
                return null;
            }

            var layers = SightLayers();
            var rows = new List<object?>();
            /* Parts attached to this one are children of its transform, so the walk stays below `model` and still has to leave out any part nested under it. */
            foreach (var collider in model.GetComponentsInChildren<Collider>(false))
            {
                if (collider == null || !collider.enabled
                    || !ColliderMeshes.IsSolid(collider.isTrigger, collider == part.collider, HighLogic.LoadedSceneIsEditor)
                    || (layers & (1 << collider.gameObject.layer)) == 0
                    || PartMeshBounds.BelongsToAnotherPart(collider.transform, model))
                {
                    continue;
                }

                if (!(Solid(collider) is { } solid))
                {
                    continue;
                }

                var toPart = PartMeshBounds.ToPart(collider.transform, part.transform);
                var positions = solid.Positions;
                for (var i = 0; i + 2 < positions.Length; i += 3)
                {
                    var p = toPart.MultiplyPoint3x4(new Vector3(positions[i], positions[i + 1], positions[i + 2]));
                    positions[i] = p.x;
                    positions[i + 1] = p.y;
                    positions[i + 2] = p.z;
                }
                rows.Add(new Dictionary<string, object?>
                {
                    ["key"] = collider.name,
                    ["positions"] = positions,
                    ["triangles"] = solid.Triangles,
                });
            }
            return rows;
        }

        /* A wheel collider is a ray of its own and stops nothing, so only the four solid kinds are read. */
        private static (float[] Positions, int[] Triangles)? Solid(Collider collider)
        {
            switch (collider)
            {
                case BoxCollider box:
                    return ColliderMeshes.Box(Floats(box.center), Floats(box.size));
                case SphereCollider sphere:
                    return ColliderMeshes.Capsule(Floats(sphere.center), sphere.radius, 2f * sphere.radius, 1);
                case CapsuleCollider capsule:
                    return ColliderMeshes.Capsule(Floats(capsule.center), capsule.radius, capsule.height, capsule.direction);
                case MeshCollider mesh when mesh.sharedMesh != null:
                    var vertices = PartMeshBounds.VerticesOf(mesh.sharedMesh);
                    if (vertices == null || vertices.Length > MostPoints)
                    {
                        var bounds = mesh.sharedMesh.bounds;
                        return ColliderMeshes.Box(Floats(bounds.center), Floats(bounds.size));
                    }

                    var positions = new float[vertices.Length * 3];
                    for (var i = 0; i < vertices.Length; i++)
                    {
                        positions[i * 3] = vertices[i].x;
                        positions[i * 3 + 1] = vertices[i].y;
                        positions[i * 3 + 2] = vertices[i].z;
                    }
                    return (positions, mesh.sharedMesh.triangles);
                default:
                    return null;
            }
        }

        private static float[] Floats(Vector3 v) => new[] { v.x, v.y, v.z };
    }
}
