using System;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using ModuleWheels;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// Reads what a flight model needs of the craft on the editor floor and of the
    /// launch site it is bound for, into the raw dictionaries
    /// <c>EditorPhysicsViewProvider</c> maps. Main thread only.
    /// </summary>
    internal static class EditorPhysicsRead
    {
        /// <summary>The height steps the atmosphere table is read at, up to the body's air depth.</summary>
        private const double AtmosphereStepMetres = 1000.0;

        public static Dictionary<string, object?> Physics(ShipConstruct ship, Part root, int revision, string aerodynamics)
        {
            var physics = Rows(ship.parts, root, Id, "editor.physics", true);
            physics["revision"] = revision;
            physics["aerodynamics"] = aerodynamics;
            return physics;
        }

        /// <summary>
        /// The flying vessel's figures for <c>vessel.flightModel</c>: its parts keyed
        /// by flight id, as <c>vessel.parts</c> keys them, and the air of the body it
        /// is about at the vessel's own place.
        /// </summary>
        public static Dictionary<string, object?> FlightModel(Vessel vessel, string aerodynamics)
        {
            var model = Rows(vessel.parts, vessel.rootPart, FlightId, "vessel.flightModel", false);
            model["aerodynamics"] = aerodynamics;
            var body = vessel.mainBody;
            model["bodyName"] = body != null ? body.bodyName : "";
            model["atmosphere"] = body != null && body.atmosphere ? Atmosphere(body, vessel.latitude, vessel.longitude) : null;
            model["vesselId"] = vessel.id.ToString();
            return model;
        }

        private static Dictionary<string, object?> Rows(IEnumerable<Part> parts, Part root, Func<Part, string> id, string topic, bool atRest)
        {
            var inverseRoot = Quaternion.Inverse(root.transform.rotation);
            var rows = new List<object?>();
            foreach (var part in parts)
            {
                if (part == null)
                {
                    continue;
                }

                try
                {
                    rows.Add(PartRow(part, inverseRoot, id, atRest));
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited(topic + " read failed on \"" + part.name + "\", skipping", ex);
                    rows.Add(new Dictionary<string, object?> { ["id"] = id(part) });
                }
            }

            return new Dictionary<string, object?>
            {
                ["rootPartId"] = id(root),
                ["parts"] = rows,
            };
        }

        public static Dictionary<string, object?>? Launch(string site)
        {
            var setup = PSystemSetup.Instance;
            if (setup == null || string.IsNullOrEmpty(site))
            {
                return null;
            }

            CelestialBody? body;
            double latitude, longitude, altitude, heading;
            var facility = setup.GetSpaceCenterFacility(site);
            if (facility != null)
            {
                body = facility.hostBody;
                if (!SpawnPoint(facility.spawnPoints, out latitude, out longitude, out altitude, out heading))
                {
                    return null;
                }
            }
            else
            {
                var launchSite = setup.GetLaunchSite(site);
                if (launchSite == null)
                {
                    return null;
                }

                body = launchSite.Body;
                if (!SpawnPoint(launchSite.spawnPoints, out latitude, out longitude, out altitude, out heading))
                {
                    return null;
                }
            }

            if (body == null)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["siteName"] = site,
                ["latitude"] = latitude,
                ["longitude"] = longitude,
                ["altitude"] = altitude,
                ["bodyName"] = body.bodyName,
                ["atmosphere"] = body.atmosphere ? Atmosphere(body, latitude, longitude) : null,
                ["heading"] = heading,
            };
        }

        private static bool SpawnPoint(Array? points, out double latitude, out double longitude, out double altitude, out double heading)
        {
            latitude = longitude = altitude = heading = 0.0;
            if (points == null)
            {
                return false;
            }

            foreach (var item in points)
            {
                if (item is PSystemSetup.SpaceCenterFacility.SpawnPoint facilityPoint && Resolved(facilityPoint))
                {
                    latitude = facilityPoint.latitude;
                    longitude = facilityPoint.longitude;
                    altitude = facilityPoint.altitude;
                    heading = HeadingOf(facilityPoint.GetSpawnPointTransform(), latitude, longitude);
                    return true;
                }

                if (item is LaunchSite.SpawnPoint sitePoint && Resolved(sitePoint))
                {
                    latitude = sitePoint.latitude;
                    longitude = sitePoint.longitude;
                    altitude = sitePoint.altitude;
                    heading = HeadingOf(sitePoint.GetSpawnPointTransform(), latitude, longitude);
                    return true;
                }
            }

            return false;
        }

        /* The spawn point's forward axis laid flat on the ground at the site, as a compass bearing, or 0 when the point has no transform to read. */
        private static double HeadingOf(Transform? spawn, double latitude, double longitude)
        {
            if (spawn == null)
            {
                return 0.0;
            }

            var phi = latitude * Math.PI / 180.0;
            var lambda = longitude * Math.PI / 180.0;
            var up = new Vector3d(Math.Cos(phi) * Math.Cos(lambda), Math.Sin(phi), Math.Cos(phi) * Math.Sin(lambda));
            var forward = (Vector3d)spawn.forward;
            var east = Vector3d.Cross(Vector3d.up, up).normalized;
            var north = Vector3d.Cross(up, east);
            var bearing = Math.Atan2(Vector3d.Dot(forward, east), Vector3d.Dot(forward, north)) * 180.0 / Math.PI;
            return (bearing % 360.0 + 360.0) % 360.0;
        }

        private static bool Resolved(PSystemSetup.SpaceCenterFacility.SpawnPoint point)
        {
            if (!point.latlonaltSet)
            {
                point.SetSpawnPointLatLonAlt();
            }

            return point.latlonaltSet;
        }

        private static bool Resolved(LaunchSite.SpawnPoint point)
        {
            if (!point.latlonaltSet)
            {
                point.SetSpawnPointLatLonAlt();
            }

            return point.latlonaltSet;
        }

        /* The temperature is the base curve plus the offset the flight integrator adds for the site's latitude, the sun's place and the season, which the game computes from live scene transforms the editors do not keep. */
        private static Dictionary<string, object?> Atmosphere(CelestialBody body, double latitude, double longitude)
        {
            var offset = TemperatureOffset(body, latitude, longitude);
            var altitudes = new List<double>();
            var pressures = new List<double>();
            var temperatures = new List<double>();
            for (var altitude = 0.0; ; altitude += AtmosphereStepMetres)
            {
                var at = Math.Min(altitude, body.atmosphereDepth);
                altitudes.Add(at);
                pressures.Add(body.GetPressure(at));
                temperatures.Add(body.GetFullTemperature(at, offset));
                if (at >= body.atmosphereDepth)
                {
                    break;
                }
            }

            return new Dictionary<string, object?>
            {
                ["depth"] = body.atmosphereDepth,
                ["molarMass"] = body.atmosphereMolarMass,
                ["adiabaticIndex"] = body.atmosphereAdiabaticIndex,
                ["altitude"] = altitudes.ToArray(),
                ["pressure"] = pressures.ToArray(),
                ["temperature"] = temperatures.ToArray(),
                ["convectionMultiplier"] = body.convectionMultiplier,
                ["shockTemperatureMultiplier"] = body.shockTemperatureMultiplier,
                ["reentryHeatScale"] = ReentryHeatScale(),
            };
        }

        private static double? ReentryHeatScale()
        {
            var difficulty = HighLogic.CurrentGame?.Parameters?.Difficulty;
            return difficulty != null ? (double)difficulty.ReentryHeatScale : (double?)null;
        }

        /* The game keeps an open bay on the list and shields a part while any bay or fairing on it is closed. */
        private static List<object?>? ShieldedBy(Part part, Func<Part, string> id)
        {
            if (part.airstreamShields == null)
            {
                return null;
            }

            var closed = new List<object?>();
            foreach (var shield in part.airstreamShields)
            {
                if (ClosedShield(shield) is { } by)
                {
                    closed.Add(id(by));
                }
            }

            return closed;
        }

        private static Part? ClosedShield(IAirstreamShield? shield)
        {
            if (shield == null || (shield is PartModule module && module == null) || !shield.ClosedAndLocked())
            {
                return null;
            }

            var by = shield.GetPart();
            return by != null ? by : null;
        }

        /// <summary>Adds what <c>shieldedBy</c> is read from to a fingerprint, without allocating.</summary>
        public static void AddShielding(ref FlightModelKey key, Part part)
        {
            key.Add((ulong)part.persistentId);
            if (part.airstreamShields == null)
            {
                return;
            }

            for (var i = 0; i < part.airstreamShields.Count; i++)
            {
                if (ClosedShield(part.airstreamShields[i]) is { } by)
                {
                    key.Add((ulong)by.persistentId);
                }
            }
        }

        /* The module never answers less than Mathf.Epsilon, so a fairing with no panels left is told by its panel list. */
        private static Dictionary<string, object?>? FairingPanels(Part part)
        {
            var fairing = part.Modules.GetModule<ModuleProceduralFairing>();
            if (fairing == null || fairing.Panels == null || fairing.Panels.Count == 0)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["mass"] = (double)fairing.GetModuleMass(0f, ModifierStagingSituation.UNSTAGED),
                ["jettisonedByStage"] = fairing.stagingEnabled,
            };
        }

        /* A module that leaves the drag cubes alone changes no drag when its shroud goes. */
        private static ModuleJettison? ShroudModule(Part part)
        {
            foreach (var module in part.Modules.GetModules<ModuleJettison>())
            {
                if (module.useMultipleDragCubes)
                {
                    return module;
                }
            }

            return null;
        }

        /* The editor's own answer is set a frame after a part is attached, so for a part in the editor the module's rule is applied here: the shroud shows while something is mounted at its node. */
        private static bool ShroudOn(Part part, ModuleJettison shroud, bool atRest)
        {
            if (!atRest)
            {
                return !shroud.isJettisoned;
            }

            if (shroud.shroudHideOverride)
            {
                return false;
            }

            var node = part.FindAttachNode(shroud.bottomNodeName);
            return shroud.ignoreNodes || node == null || node.attachedPart != null;
        }

        /* A part whose variants have cubes of their own has none named Clean, and its bare drag is left unsaid. */
        private static Dictionary<string, object?>? Shroud(Part part, Func<Part, string> id, bool atRest)
        {
            var shroud = ShroudModule(part);
            if (shroud == null || !ShroudOn(part, shroud, atRest) || part.DragCubes?.GetCube("Fairing") == null || NamedCube(part, "Clean") is not { } bare)
            {
                return null;
            }

            var below = part.FindAttachNode(shroud.bottomNodeName)?.attachedPart;
            var parts = below != null && shroud.decoupleEnabled && !shroud.ignoreNodes && !shroud.shroudHideOverride;
            return new Dictionary<string, object?>
            {
                ["bareDragCube"] = bare,
                ["belowPartId"] = parts ? id(below!) : null,
                ["jettisonedByStage"] = shroud.stagingEnabled && !shroud.manualJettison,
            };
        }

        /* The game sets a negative absorptiveConstant to the emissiveConstant when the part starts, which an editor part has not done yet, so the same rule is applied here. */
        private static Dictionary<string, object?> Thermal(Part part)
        {
            var absorptive = part.absorptiveConstant < 0 ? part.emissiveConstant : part.absorptiveConstant;
            var ablator = part.Modules.GetModule<ModuleAblator>();
            return new Dictionary<string, object?>
            {
                ["thermalMassModifier"] = part.thermalMassModifier,
                ["skinThermalMassModifier"] = part.skinThermalMassModifier,
                ["skinMassPerArea"] = part.skinMassPerArea,
                ["heatConductivity"] = part.heatConductivity,
                ["skinInternalConductionMult"] = part.skinInternalConductionMult,
                ["skinSkinConductionMult"] = part.skinSkinConductionMult,
                ["heatConvectiveConstant"] = part.heatConvectiveConstant,
                ["emissiveConstant"] = part.emissiveConstant,
                ["absorptiveConstant"] = absorptive,
                ["shieldedFromAirstream"] = part.ShieldedFromAirstream,
                ["ablator"] = ablator == null ? null : new Dictionary<string, object?>
                {
                    ["resource"] = ablator.ablativeResource,
                    ["lossExp"] = ablator.lossExp,
                    ["lossConst"] = ablator.lossConst,
                    ["pyrolysisLossFactor"] = ablator.pyrolysisLossFactor,
                    ["ablationTempThresh"] = ablator.ablationTempThresh,
                    ["reentryConductivity"] = ablator.reentryConductivity,
                    ["nodeName"] = ablator.useNode ? ablator.nodeName : null,
                    ["nodeDirection"] = NodeDirection(part, ablator),
                },
            };
        }

        private static double TemperatureOffset(CelestialBody body, double latitude, double longitude)
        {
            try
            {
                var sun = Planetarium.fetch.Sun;
                if (sun == null || sun == body)
                {
                    return 0.0;
                }

                var ut = Planetarium.GetUniversalTime();
                /* The orbit's own relative positions are expressed in the scene's rotating frame, which the editors leave turning with the body; the inertial form is the one the body's rotation angle is measured against. */
                var toBody = Vector3d.zero;
                for (var walk = body; walk != null && walk.orbit != null; walk = walk.referenceBody)
                {
                    toBody += walk.orbit.getPositionFromTrueAnomaly(walk.orbit.TrueAnomalyAtUT(ut), false);
                }

                if (toBody.magnitude == 0.0)
                {
                    return 0.0;
                }

                var toSun = -toBody.normalized;
                var rotation = (body.initialRotation + (360.0 * ut / body.rotationPeriod)) % 360.0;
                var referencing = CelestialBody.GetBodyReferencing(body, sun);
                var orbit = referencing.orbit;
                double? fraction = null;
                if (orbit.eccentricity != 0.0)
                {
                    fraction = (orbit.getRelativePositionAtUT(ut).magnitude - orbit.PeR) / (orbit.ApR - orbit.PeR);
                }

                var curves = new HeatingCurves
                {
                    LatitudeBias = x => body.latitudeTemperatureBiasCurve.Evaluate((float)x),
                    LatitudeSunMultiplier = x => body.latitudeTemperatureSunMultCurve.Evaluate((float)x),
                    AxialSunBias = x => body.axialTemperatureSunBiasCurve.Evaluate((float)x),
                    AxialSunMultiplier = x => body.axialTemperatureSunMultCurve.Evaluate((float)x),
                    EccentricityBias = x => body.eccentricityTemperatureBiasCurve.Evaluate((float)x),
                };
                var site = new SiteSun(latitude, longitude, rotation, body.rotationPeriod, toSun.x, toSun.y, toSun.z);
                return AtmosphereHeating.Offset(site, orbit.TrueAnomalyAtUT(ut), fraction, curves);
            }
            catch (Exception)
            {
                return 0.0;
            }
        }

        private static string Id(Part part) => part.persistentId.ToString(CultureInfo.InvariantCulture);

        private static string FlightId(Part part) => part.flightID.ToString(CultureInfo.InvariantCulture);

        private static double[] Vec(Vector3 v) => new double[] { v.x, v.y, v.z };

        private static double[]? NodeDirection(Part part, ModuleAblator ablator)
        {
            if (!ablator.useNode) return null;
            var node = part.FindAttachNode(ablator.nodeName);
            return node == null ? null : Vec(node.orientation.normalized);
        }

        private static Dictionary<string, object?> PartRow(Part part, Quaternion inverseRoot, Func<Part, string> id, bool atRest)
        {
            var turn = inverseRoot * part.transform.rotation;
            var resources = new List<object?>();
            foreach (PartResource resource in part.Resources)
            {
                if (resource != null && resource.info != null)
                {
                    resources.Add(new Dictionary<string, object?> { ["name"] = resource.resourceName, ["density"] = (double)resource.info.density, ["displayName"] = resource.info.displayName, ["specificHeatCapacity"] = (double)resource.info.specificHeatCapacity });
                }
            }

            var attachments = new List<object?>();
            if (part.attachNodes != null)
            {
                foreach (var node in part.attachNodes)
                {
                    if (node != null && node.nodeType == AttachNode.NodeType.Stack && node.attachedPart != null)
                    {
                        attachments.Add(new Dictionary<string, object?>
                        {
                            ["partId"] = id(node.attachedPart),
                            ["direction"] = Vec(node.orientation.normalized),
                        });
                    }
                }
            }

            var engines = new List<object?>();
            var engineModules = part.Modules.GetModules<ModuleEngines>();
            foreach (var engine in engineModules)
            {
                engines.Add(Engine(part, engine));
            }

            var drag = DragFigureOf(part, atRest);
            var colliders = Colliders(part);
            return new Dictionary<string, object?>
            {
                ["id"] = id(part),
                ["rotation"] = new double[] { turn.x, turn.y, turn.z, turn.w },
                ["crossfeed"] = part.fuelCrossFeed,
                ["angularDrag"] = (double)part.angularDrag,
                ["crashTolerance"] = (double)part.crashTolerance,
                ["bodyLiftMultiplier"] = (double)part.bodyLiftMultiplier,
                ["bodyLiftProviderPartId"] = BodyLiftProvider(part) is { } provider ? id(provider) : null,
                ["thermal"] = Thermal(part),
                ["shieldedBy"] = ShieldedBy(part, id),
                ["fairingPanels"] = FairingPanels(part),
                ["centreOfMassOffset"] = Vec(part.CoMOffset),
                ["inertia"] = atRest ? SolidInertia.PerTonne(Solids(colliders)) : Inertia(part),
                ["centreOfPressureOffset"] = Vec(part.CoPOffset),
                ["centreOfLiftOffset"] = Vec(part.CoLOffset),
                ["dragCube"] = drag.Cube is { } blend ? Cube(blend.Area, blend.Drag, blend.Depth, blend.Center, blend.Size) : null,
                ["dragModel"] = drag.Model,
                ["shroud"] = Shroud(part, id, atRest),
                ["colliders"] = colliders,
                ["resources"] = resources,
                ["stackAttachments"] = attachments,
                ["engines"] = engines,
                ["engineModes"] = EngineModesRow.Of(engineModules, part.Modules.GetModule<MultiModeEngine>()),
                ["liftingSurface"] = LiftingSurface(part, id),
                ["reactionWheel"] = ReactionWheel(part),
                ["rcs"] = Rcs(part),
                ["parachute"] = Parachute(part),
                ["canopies"] = Canopies(part),
                ["wheel"] = Wheel(part),
                ["power"] = EditorPowerRead.Rows(part),
                ["decoupler"] = part.Modules.GetModules<ModuleDecouplerBase>().Count > 0,
                ["launchClamp"] = part.isLaunchClamp(),
            };
        }

        /* A part whose colliders cannot be read still has every other figure, so the read is on its own and leaves the shapes not known. */
        private static List<object?>? Colliders(Part part)
        {
            try
            {
                return PartColliderRead.Rows(part);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("editor.physics collider read failed on \"" + (part.partInfo != null ? part.partInfo.name : part.name) + "\", skipping", ex);
                return null;
            }
        }

        private static readonly Dictionary<Part.DragModel, string> DragModelNames = NamesOfDragModels();

        private static Dictionary<Part.DragModel, string> NamesOfDragModels()
        {
            var names = new Dictionary<Part.DragModel, string>();
            foreach (Part.DragModel model in Enum.GetValues(typeof(Part.DragModel)))
            {
                names[model] = model.ToString().ToLowerInvariant();
            }

            return names;
        }

        /// <summary>The drag model's name in lower case, as <see cref="DragCubeBlend"/> takes it, without the cost of naming it again each read.</summary>
        internal static string DragModelName(Part.DragModel model) =>
            DragModelNames.TryGetValue(model, out var name) ? name : model.ToString().ToLowerInvariant();

        /* A part in the editor has every cube at weight 1, so the cubes its modules own are set to the pad state; a part in flight keeps the weights the game holds. */
        /* The game fills DragCubes.Weighted* once a part is in flight, so in the editor the blend is made from the cube list the way the game makes it. A procedural part has no list: the game renders its cube, which is asked for here and left out if the editor cannot give it. */
        private static DragFigure DragFigureOf(Part part, bool atRest)
        {
            var cubes = part.DragCubes;
            if (cubes == null)
            {
                return new DragFigure("none", null);
            }

            var parachute = part.Modules.GetModules<ModuleParachute>().Count > 0;
            var deployable = part.Modules.GetModules<ModuleDeployablePart>().Count > 0;
            var shroud = ShroudModule(part);
            var shrouded = shroud == null ? (bool?)null : ShroudOn(part, shroud, atRest);
            var list = new List<WeightedCube>();
            foreach (var cube in cubes.Cubes)
            {
                var weight = DragCubeBlend.WeightOf(cube.Name, cube.Weight, atRest, parachute, deployable, shrouded);
                list.Add(new WeightedCube(weight, cube.Area, cube.Drag, cube.Depth, Axes(cube.Center), Axes(cube.Size)));
            }

            return DragCubeBlend.Resolve(DragModelName(part.dragModel), cubes.None, cubes.Procedural, list, () => RenderedCube(cubes));
        }

        private static BlendedCube? RenderedCube(DragCubeList cubes)
        {
            try
            {
                cubes.SetDragWeights();
            }
            catch (Exception)
            {
                return null;
            }

            var area = cubes.WeightedArea;
            if (area == null || area.Length != 6 || cubes.WeightedDrag == null || cubes.WeightedDepth == null)
            {
                return null;
            }

            var any = false;
            foreach (var value in area)
            {
                any |= value != 0f;
            }

            return any ? new BlendedCube(area, cubes.WeightedDrag, cubes.WeightedDepth, Axes(cubes.WeightedCenter), Axes(cubes.WeightedSize)) : (BlendedCube?)null;
        }

        private static Dictionary<string, object?>? Cube(float[]? area, float[]? drag, float[]? depth, float[]? center = null, float[]? size = null)
        {
            if (area == null || drag == null || depth == null || area.Length != 6 || drag.Length != 6 || depth.Length != 6)
            {
                return null;
            }

            var row = new Dictionary<string, object?> { ["area"] = Doubles(area), ["drag"] = Doubles(drag), ["depth"] = Doubles(depth) };
            if (center != null && size != null && center.Length == 3 && size.Length == 3)
            {
                row["center"] = Doubles(center);
                row["size"] = Doubles(size);
            }

            return row;
        }

        private static float[] Axes(UnityEngine.Vector3 v) => new[] { v.x, v.y, v.z };

        private static double[] Doubles(float[] values)
        {
            var result = new double[values.Length];
            for (var i = 0; i < values.Length; i++)
            {
                result[i] = values[i];
            }

            return result;
        }

        /* The thrust acts at the mean of the engine's thrust transforms and pushes along the mean of their backward axes, both in the part's frame. */
        private static Dictionary<string, object?> Engine(Part part, ModuleEngines engine)
        {
            var position = Vector3.zero;
            var direction = Vector3.zero;
            var restPosition = Vector3.zero;
            var restDirection = Vector3.zero;
            var gimballed = false;
            var rests = GimbalRests(part);
            var count = 0;
            foreach (var thrust in engine.thrustTransforms)
            {
                if (thrust == null)
                {
                    continue;
                }

                position += part.transform.InverseTransformPoint(thrust.position);
                direction += part.transform.InverseTransformDirection(-thrust.forward);
                var joints = GimbalJoints(part, thrust, rests);
                gimballed |= joints.Count > 0;
                var at = thrust.position;
                var push = -thrust.forward;
                GimbalRest.Centre(joints, ref at, ref push);
                restPosition += part.transform.InverseTransformPoint(at);
                restDirection += part.transform.InverseTransformDirection(push);
                count++;
            }

            if (count > 0)
            {
                position /= count;
                direction = direction.normalized;
                restPosition /= count;
                restDirection = restDirection.normalized;
            }

            var curve = new List<object?>();
            foreach (var key in engine.atmosphereCurve.Curve.keys)
            {
                curve.Add(new Dictionary<string, object?>
                {
                    ["time"] = (double)key.time,
                    ["value"] = (double)key.value,
                    ["inTangent"] = (double)key.inTangent,
                    ["outTangent"] = (double)key.outTangent,
                });
            }

            var propellants = new List<object?>();
            foreach (var propellant in engine.propellants)
            {
                propellants.Add(new Dictionary<string, object?> { ["name"] = propellant.name, ["ratio"] = (double)propellant.ratio });
            }

            var gimbal = part.FindModuleImplementing<ModuleGimbal>();
            var row = new Dictionary<string, object?>
            {
                ["atmCurve"] = engine.useAtmCurve ? CurveKeys(engine.atmCurve) : new List<object?>(),
                ["velCurve"] = engine.useVelCurve ? CurveKeys(engine.velCurve) : new List<object?>(),
                ["flameoutFlow"] = (double)engine.flameoutBar,
                ["accelerationSpeed"] = engine.useEngineResponseTime ? (double)engine.engineAccelerationSpeed : (double?)null,
                ["decelerationSpeed"] = engine.useEngineResponseTime ? (double)engine.engineDecelerationSpeed : (double?)null,
                ["maxThrust"] = (double)engine.maxThrust,
                ["thrustPercentage"] = (double)engine.thrustPercentage,
                ["throttleLocked"] = engine.throttleLocked,
                ["propellants"] = propellants,
                ["ispCurve"] = curve,
                ["gimbalRange"] = gimbal != null ? (double)gimbal.gimbalRange : 0.0,
                ["gimbalPosition"] = GimbalPosition(part, engine, gimbal) is { } pivot ? Vec(pivot) : null,
                ["thrustPosition"] = Vec(position),
                ["thrustDirection"] = Vec(direction),
                ["restThrustPosition"] = gimballed ? Vec(restPosition) : null,
                ["restThrustDirection"] = gimballed ? Vec(restDirection) : null,
            };
            AddGimbal(row, part, engine, rests);
            return row;
        }

        /* The settings of the gimbal that turns the engine's first gimballed nozzle, and the axes it turns that nozzle about, centred. */
        private static void AddGimbal(Dictionary<string, object?> row, Part part, ModuleEngines engine, Dictionary<Transform, Quaternion> rests)
        {
            foreach (var thrust in engine.thrustTransforms)
            {
                if (thrust == null)
                {
                    continue;
                }

                foreach (var gimbal in part.Modules.GetModules<ModuleGimbal>())
                {
                    var pivot = gimbal.gimbalTransforms?.Find(t => t != null && thrust.IsChildOf(t));
                    if (pivot == null)
                    {
                        continue;
                    }

                    var joints = GimbalJoints(part, pivot, rests);
                    row["gimbalAxisX"] = Vec(AtRest(part, pivot.right, joints));
                    row["gimbalAxisY"] = Vec(AtRest(part, pivot.up, joints));
                    row["gimbalRangeXPositive"] = GimbalSwing(gimbal, gimbal.gimbalRangeXP, gimbal.xMult);
                    row["gimbalRangeXNegative"] = GimbalSwing(gimbal, gimbal.gimbalRangeXN, gimbal.xMult);
                    row["gimbalRangeYPositive"] = GimbalSwing(gimbal, gimbal.gimbalRangeYP, gimbal.yMult);
                    row["gimbalRangeYNegative"] = GimbalSwing(gimbal, gimbal.gimbalRangeYN, gimbal.yMult);
                    row["gimbalLimiter"] = (double)gimbal.gimbalLimiter;
                    row["gimbalLock"] = gimbal.gimbalLock;
                    row["gimbalResponseSpeed"] = gimbal.useGimbalResponseSpeed ? (double)gimbal.gimbalResponseSpeed : (double?)null;
                    return;
                }
            }
        }

        private static Vector3 AtRest(Part part, Vector3 axis, List<GimbalJoint> joints)
        {
            var origin = Vector3.zero;
            GimbalRest.Centre(joints, ref origin, ref axis);
            return part.transform.InverseTransformDirection(axis).normalized;
        }

        /* The game scales the axis it turns about, not the angle, so a multiplier of zero stops the turn and any other leaves it whole. A range the part does not state is the gimbal's plain one. */
        private static double GimbalSwing(ModuleGimbal gimbal, float range, float axisMultiplier)
        {
            if (axisMultiplier == 0f)
            {
                return 0.0;
            }

            return range < 0f ? gimbal.gimbalRange : range;
        }

        /* The rotation the game sets each gimbal transform to before it adds the controls' swing, taken when the part started. */
        private static Dictionary<Transform, Quaternion> GimbalRests(Part part)
        {
            var rests = new Dictionary<Transform, Quaternion>();
            foreach (var gimbal in part.Modules.GetModules<ModuleGimbal>())
            {
                if (gimbal.gimbalTransforms == null || gimbal.initRots == null)
                {
                    continue;
                }

                for (var i = 0; i < gimbal.gimbalTransforms.Count && i < gimbal.initRots.Count; i++)
                {
                    if (gimbal.gimbalTransforms[i] != null)
                    {
                        rests[gimbal.gimbalTransforms[i]] = gimbal.initRots[i];
                    }
                }
            }

            return rests;
        }

        /* The gimbal transforms a nozzle hangs from, itself included, nearest first. */
        private static List<GimbalJoint> GimbalJoints(Part part, Transform nozzle, Dictionary<Transform, Quaternion> rests)
        {
            var joints = new List<GimbalJoint>();
            for (var at = nozzle; at != null && at != part.transform && at.parent != null; at = at.parent)
            {
                if (rests.TryGetValue(at, out var rest))
                {
                    joints.Add(new GimbalJoint(at.position, at.parent.rotation, at.rotation, rest));
                }
            }

            return joints;
        }

        /*
         * The game turns each gimbal transform and every nozzle under it, so a
         * nozzle's thrust swings about the gimbal transform it hangs from. A
         * nozzle under none keeps its own place in the mean.
         */
        private static Vector3? GimbalPosition(Part part, ModuleEngines engine, ModuleGimbal? gimbal)
        {
            if (gimbal == null)
            {
                return null;
            }

            var pivots = part.FindModelTransforms(gimbal.gimbalTransformName);
            var sum = Vector3.zero;
            var count = 0;
            var turned = false;
            foreach (var thrust in engine.thrustTransforms)
            {
                if (thrust == null)
                {
                    continue;
                }

                var at = thrust;
                foreach (var pivot in pivots)
                {
                    if (pivot != null && thrust.IsChildOf(pivot))
                    {
                        at = pivot;
                        turned = true;
                        break;
                    }
                }

                sum += part.transform.InverseTransformPoint(at.position);
                count++;
            }

            return turned ? sum / count : (Vector3?)null;
        }

        /*
         * In the editor the tensor of a part's body is not the part's own: several
         * parts stacked on each other read one figure, and a small part reads 1
         * about every axis. Each part's is worked out from its own solid shapes,
         * which gives close to what the game holds it at in flight.
         */
        private static List<(float[] Positions, int[] Triangles)> Solids(List<object?>? colliders)
        {
            var solids = new List<(float[] Positions, int[] Triangles)>();
            foreach (var row in colliders ?? new List<object?>())
            {
                if (row is Dictionary<string, object?> shape
                    && shape["positions"] is float[] positions
                    && shape["triangles"] is int[] triangles)
                {
                    solids.Add((positions, triangles));
                }
            }

            return solids;
        }

        /*
         * The game divides the tensor by the body's mass, or by 1 when it is
         * lighter, and multiplies it back the same way in flight, so the same
         * division gives the figure it keeps. The tensor comes as its principal
         * values and the turn to their axes.
         */
        private static double[]? Inertia(Part part)
        {
            var body = part.rb;
            if (body == null)
            {
                return null;
            }

            var along = body.inertiaTensor / Mathf.Max(1f, body.mass);
            if (along.x <= 0f || along.y <= 0f || along.z <= 0f)
            {
                return null;
            }

            var turn = body.inertiaTensorRotation;
            var x = turn * Vector3.right;
            var y = turn * Vector3.up;
            var z = turn * Vector3.forward;
            double About(int r, int c) => (along.x * x[r] * x[c]) + (along.y * y[r] * y[c]) + (along.z * z[r] * z[c]);
            return new[] { About(0, 0), About(1, 1), About(2, 2), About(0, 1), About(0, 2), About(1, 2) };
        }

        /* A thruster pushes the craft opposite to the axis its transform points the exhaust along, which is the transform's forward when the module uses it and its up otherwise. */
        private static List<object?> Rcs(Part part)
        {
            var modules = new List<object?>();
            foreach (var rcs in part.Modules.GetModules<ModuleRCS>())
            {
                var directions = new List<object?>();
                if (rcs.thrusterTransforms != null)
                {
                    foreach (var thruster in rcs.thrusterTransforms)
                    {
                        if (thruster == null)
                        {
                            continue;
                        }

                        var exhaust = rcs.useZaxis ? thruster.forward : thruster.up;
                        directions.Add(Vec(part.transform.InverseTransformDirection(-exhaust).normalized));
                    }
                }

                var propellants = new List<object?>();
                foreach (var propellant in rcs.propellants)
                {
                    propellants.Add(new Dictionary<string, object?> { ["name"] = propellant.name, ["ratio"] = (double)propellant.ratio });
                }

                modules.Add(new Dictionary<string, object?>
                {
                    ["thrusterPower"] = (double)rcs.thrusterPower,
                    ["thrustPercentage"] = (double)rcs.thrustPercentage,
                    ["fullThrust"] = rcs.fullThrust,
                    ["fullThrustMin"] = (double)rcs.fullThrustMin,
                    ["propellants"] = propellants,
                    ["ispCurve"] = CurveKeys(rcs.atmosphereCurve),
                    ["thrusterDirections"] = directions,
                });
            }

            return modules;
        }

        private static List<object?> CurveKeys(FloatCurve curve)
        {
            var keys = new List<object?>();
            foreach (var key in curve.Curve.keys)
            {
                keys.Add(new Dictionary<string, object?>
                {
                    ["time"] = (double)key.time,
                    ["value"] = (double)key.value,
                    ["inTangent"] = (double)key.inTangent,
                    ["outTangent"] = (double)key.outTangent,
                });
            }

            return keys;
        }

        /* The normal is the module's axis and sign applied to its base transform, which is the part's own unless the module names another, then turned into the part's frame. */
        private static Dictionary<string, object?>? LiftingSurface(Part part, Func<Part, string> id)
        {
            var surface = part.FindModuleImplementing<ModuleLiftingSurface>();
            if (surface == null)
            {
                return null;
            }

            var baseTransform = string.IsNullOrEmpty(surface.transformName)
                ? part.partTransform
                : part.FindModelTransform(surface.transformName) ?? part.partTransform;
            Vector3 axis;
            switch (surface.transformDir)
            {
                case ModuleLiftingSurface.TransformDir.Z:
                    axis = baseTransform.forward;
                    break;
                case ModuleLiftingSurface.TransformDir.Y:
                    axis = baseTransform.up;
                    break;
                default:
                    axis = baseTransform.right;
                    break;
            }

            var normal = part.transform.InverseTransformDirection(axis * surface.transformSign).normalized;
            return new Dictionary<string, object?>
            {
                ["deflectionLiftCoeff"] = (double)surface.deflectionLiftCoeff,
                ["normal"] = Vec(normal),
                ["useInternalDragModel"] = surface.useInternalDragModel,
                ["ctrlSurfaceRange"] = surface is ModuleControlSurface control ? (double)control.ctrlSurfaceRange : (double?)null,
                ["ctrlSurfaceArea"] = surface is ModuleControlSurface area ? (double)area.ctrlSurfaceArea : (double?)null,
                ["ignorePitch"] = surface is ModuleControlSurface pitch ? pitch.ignorePitch : (bool?)null,
                ["liftCurve"] = surface.liftingSurfaceCurve,
                ["omnidirectional"] = surface.omnidirectional,
                ["perpendicularOnly"] = surface.perpendicularOnly,
                ["disableBodyLift"] = surface.disableBodyLift,
                ["coveringPartId"] = surface.nodeEnabled && AttachedAt(part, surface.attachNodeName) is { } covering ? id(covering) : null,
                ["airbrake"] = surface is ModuleAeroSurface brake ? Airbrake(part, brake, baseTransform) : null,
            };
        }

        private static readonly FieldInfo? FlapAtRest = typeof(ModuleControlSurface).GetField("neutral", BindingFlags.NonPublic | BindingFlags.Instance);

        /* The flap's transform is also the one the surface reads its normal from, and the game turns that normal by the deflection once more before dragging by it. Worked from the closed rotation, so it does not depend on where the flap is now. */
        private static Dictionary<string, object?>? Airbrake(Part part, ModuleAeroSurface brake, Transform flap)
        {
            if (!(FlapAtRest?.GetValue(brake) is Quaternion rest) || Quaternion.Dot(rest, rest) < 0.5f)
            {
                return null;
            }

            var open = float.IsNaN(brake.aeroDeployAngle) ? brake.ctrlSurfaceRange : brake.aeroDeployAngle;
            var limit = 1.5f * brake.ctrlSurfaceRange;
            open = Mathf.Clamp(brake.brakeDeployInvert ? -open : open, -limit, limit);
            var parent = flap.parent != null ? flap.parent.rotation : Quaternion.identity;
            var axis = brake.transformDir == ModuleLiftingSurface.TransformDir.Z ? Vector3.forward
                : brake.transformDir == ModuleLiftingSurface.TransformDir.Y ? Vector3.up
                : Vector3.right;

            double[] Normal(float angle)
            {
                var turned = parent * Quaternion.AngleAxis(angle, Vector3.right) * rest;
                var dragged = Quaternion.AngleAxis(angle, turned * Vector3.right) * (turned * axis) * brake.transformSign;
                return Vec(part.transform.InverseTransformDirection(dragged).normalized);
            }

            return new Dictionary<string, object?>
            {
                ["retractedNormal"] = Normal(0f),
                ["deployedNormal"] = Normal(open),
                ["deployed"] = brake.deploy,
            };
        }

        /* The game asks this of the part at the named node only, and takes the body lift back whenever that part stops lifting. */
        private static Part? BodyLiftProvider(Part part)
        {
            var attached = part.bodyLiftOnlyUnattachedLift ? AttachedAt(part, part.bodyLiftOnlyAttachName) : null;
            return attached != null && attached.FindModuleImplementing<ILiftProvider>() != null ? attached : null;
        }

        private static Part? AttachedAt(Part part, string nodeName)
        {
            var attached = string.IsNullOrEmpty(nodeName) ? null : part.FindAttachNode(nodeName)?.attachedPart;
            return attached != null ? attached : null;
        }

        private static Dictionary<string, object?>? ReactionWheel(Part part)
        {
            var wheel = part.FindModuleImplementing<ModuleReactionWheel>();
            return wheel == null
                ? null
                : new Dictionary<string, object?>
                {
                    ["pitchTorque"] = (double)wheel.PitchTorque,
                    ["yawTorque"] = (double)wheel.YawTorque,
                    ["rollTorque"] = (double)wheel.RollTorque,
                };
        }

        private static Dictionary<string, object?>? Wheel(Part part)
        {
            var wheel = part.FindModuleImplementing<ModuleWheelBase>();
            if (wheel == null)
            {
                return null;
            }

            var brakes = part.FindModuleImplementing<ModuleWheelBrakes>();
            var deployment = part.FindModuleImplementing<ModuleWheelDeployment>();
            return new Dictionary<string, object?>
            {
                ["radius"] = (double)wheel.radius,
                ["centre"] = Vec(wheel.wheelColliderHost != null ? part.transform.InverseTransformPoint(wheel.wheelColliderHost.position) : Vector3.zero),
                ["brakeTorque"] = brakes != null ? (double)brakes.maxBrakeTorque : (double?)null,
                ["deployed"] = deployment == null || deployment.stateString == "Deployed",
                ["deploySeconds"] = MoveSeconds(deployment, deployment?.extendDurationFactor),
                ["retractSeconds"] = MoveSeconds(deployment, deployment?.retractDurationFactor),
            };
        }

        /// <summary>
        /// ModuleWheelDeployment plays its clip from one end position to the other at
        /// <paramref name="factor"/> times normal speed, so it takes the clip's length times the
        /// distance between the positions over the factor. Null where any of those is not usable.
        /// </summary>
        private static double? MoveSeconds(ModuleWheelDeployment? deployment, float? factor)
        {
            if (deployment == null || factor == null || factor.Value <= 0f || deployment.animLength <= 0f) return null;
            var distance = Math.Abs(deployment.deployedPosition - deployment.retractedPosition);
            return distance > 0f ? (double)(deployment.animLength * distance / factor.Value) : (double?)null;
        }

        private static Dictionary<string, object?>? Parachute(Part part)
        {
            var chute = part.FindModuleImplementing<ModuleParachute>();
            if (chute == null)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["minAirPressureToOpen"] = (double)chute.minAirPressureToOpen,
                ["deployAltitude"] = (double)chute.deployAltitude,
                ["semiDeployed"] = NamedCube(part, "SEMIDEPLOYED"),
                ["deployed"] = NamedCube(part, "DEPLOYED"),
                ["opening"] = CanopyOpening(chute),
                ["chuteMaxTemp"] = chute.chuteMaxTemp,
                ["safeMult"] = chute.safeMult,
                ["machHeatMultBase"] = chute.machHeatMultBase,
                ["machHeatMultScalar"] = chute.machHeatMultScalar,
                ["machHeatMultPow"] = chute.machHeatMultPow,
                ["automateSafeDeploy"] = (double)chute.automateSafeDeploy,
            };
        }

        private static Dictionary<string, object?>? CanopyOpening(ModuleParachute chute)
        {
            var semi = CraftCapabilityReader.AnimationSeconds(chute, chute.semiDeployedAnimation, chute.semiDeploymentSpeed);
            var full = CraftCapabilityReader.AnimationSeconds(chute, chute.fullyDeployedAnimation, chute.deploymentSpeed);
            if (!(semi > 0.0 || full > 0.0))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["semiDeploySeconds"] = semi,
                ["deploySeconds"] = full,
                ["curve"] = (double)chute.deploymentCurve,
            };
        }

        /* RealChute's canopies push on the craft themselves, so the part has no drag cube for them open. */
        private static List<object?>? Canopies(Part part)
        {
            List<object?>? canopies = null;
            for (var i = 0; i < part.Modules.Count; i++)
            {
                if (RealChuteReads.Design(part.Modules[i], WarnCanopyUnread) is { } read)
                {
                    canopies = canopies ?? new List<object?>();
                    canopies.AddRange(read);
                }
            }
            return canopies;
        }

        private static void WarnCanopyUnread(string member) =>
            GonogoLog.WarnLimited("part figures could not read a RealChute canopy: " + member, key: member);

        private static Dictionary<string, object?>? NamedCube(Part part, string name)
        {
            var cube = part.DragCubes?.GetCube(name);
            return cube == null ? null : Cube(cube.Area, cube.Drag, cube.Depth, Axes(cube.Center), Axes(cube.Size));
        }
    }
}
