using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping for the <c>editor.physics</c>, <c>editor.launch</c> and
    /// <c>vessel.flightModel</c> channels. Gonogo.KSP.EditorFloor reads the editor into raw dictionaries
    /// keyed as the contract's camelCase fields, vectors as <c>[x,y,z]</c> arrays
    /// and lists as lists, and this class types them and flattens them to the
    /// wire dictionaries with the null-on-absence rules every provider follows.
    /// </summary>
    public static class EditorPhysicsViewProvider
    {
        public const string PhysicsTopic = "editor.physics";
        public const string LaunchTopic = "editor.launch";
        public const string FlightModelTopic = "vessel.flightModel";

        /// <summary>The flying vessel's figures, or null with no vessel or no vessel id to name it by.</summary>
        public static VesselFlightModel? BuildFlightModel(IDictionary<string, object?>? raw)
        {
            var vesselId = raw == null ? null : SnapshotDict.GetString(raw, "vesselId");
            if (raw == null || string.IsNullOrEmpty(vesselId))
            {
                return null;
            }

            return new VesselFlightModel
            {
                RootPartId = SnapshotDict.GetString(raw, "rootPartId") ?? "",
                Aerodynamics = SnapshotDict.GetString(raw, "aerodynamics") ?? "stock",
                Parts = Rows(raw, "parts").Select(ReadPart).ToList(),
                BodyName = SnapshotDict.GetString(raw, "bodyName") ?? "",
                Atmosphere = Row(raw, "atmosphere") is { } air ? ReadAtmosphere(air) : null,
                Meta = new PayloadMeta { Source = "vessel:" + vesselId },
            };
        }

        public static Dictionary<string, object?>? BuildFlightModelWire(IDictionary<string, object?>? raw) =>
            BuildFlightModel(raw) is { } built ? ToWire(built) : null;

        public static EditorPhysics? BuildPhysics(IDictionary<string, object?>? raw)
        {
            if (raw == null)
            {
                return null;
            }

            return new EditorPhysics
            {
                Revision = SnapshotDict.GetInt(raw, "revision") ?? 0,
                RootPartId = SnapshotDict.GetString(raw, "rootPartId") ?? "",
                Aerodynamics = SnapshotDict.GetString(raw, "aerodynamics") ?? "stock",
                Parts = Rows(raw, "parts").Select(ReadPart).ToList(),
            };
        }

        public static EditorLaunch? BuildLaunch(IDictionary<string, object?>? raw)
        {
            if (raw == null)
            {
                return null;
            }

            return new EditorLaunch
            {
                SiteName = SnapshotDict.GetString(raw, "siteName") ?? "",
                Latitude = SnapshotDict.GetDouble(raw, "latitude") ?? 0.0,
                Longitude = SnapshotDict.GetDouble(raw, "longitude") ?? 0.0,
                Altitude = SnapshotDict.GetDouble(raw, "altitude") ?? 0.0,
                BodyName = SnapshotDict.GetString(raw, "bodyName") ?? "",
                Atmosphere = Row(raw, "atmosphere") is { } air ? ReadAtmosphere(air) : null,
                Heading = SnapshotDict.GetDouble(raw, "heading") ?? 0.0,
            };
        }

        public static Dictionary<string, object?>? BuildPhysicsWire(IDictionary<string, object?>? raw) =>
            BuildPhysics(raw) is { } built ? ToWire(built) : null;

        public static Dictionary<string, object?>? BuildLaunchWire(IDictionary<string, object?>? raw) =>
            BuildLaunch(raw) is { } built ? ToWire(built) : null;

        private static EditorPartPhysics ReadPart(IDictionary<string, object?> raw) => new EditorPartPhysics
        {
            Id = SnapshotDict.GetString(raw, "id") ?? "",
            Rotation = SnapshotDict.GetDoubleArray(raw, "rotation")?.ToList() ?? new List<double>(),
            Crossfeed = SnapshotDict.GetBool(raw, "crossfeed") ?? true,
            AngularDrag = SnapshotDict.GetDouble(raw, "angularDrag") ?? 0.0,
            CrashTolerance = SnapshotDict.GetDouble(raw, "crashTolerance"),
            BodyLiftMultiplier = SnapshotDict.GetDouble(raw, "bodyLiftMultiplier") ?? 0.0,
            BodyLiftProviderPartId = SnapshotDict.GetString(raw, "bodyLiftProviderPartId"),
            Thermal = Row(raw, "thermal") is { } thermal ? ReadThermal(thermal) : null,
            ShieldedBy = raw.TryGetValue("shieldedBy", out var shields) && shields is IEnumerable<object?> ids ? ids.OfType<string>().ToList() : null,
            FairingPanels = Row(raw, "fairingPanels") is { } panels ? ReadPanels(panels) : null,
            CentreOfMassOffset = SnapshotDict.GetVec3(raw, "centreOfMassOffset") ?? new Vec3(),
            Inertia = SnapshotDict.GetDoubleArray(raw, "inertia") is { Length: 6 } inertia ? inertia.ToList() : null,
            CentreOfPressureOffset = SnapshotDict.GetVec3(raw, "centreOfPressureOffset") ?? new Vec3(),
            CentreOfLiftOffset = SnapshotDict.GetVec3(raw, "centreOfLiftOffset") ?? new Vec3(),
            DragCube = Row(raw, "dragCube") is { } cube ? ReadCube(cube) : null,
            Shroud = Row(raw, "shroud") is { } shroud ? ReadShroud(shroud) : null,
            Colliders = raw.TryGetValue("colliders", out var solids) && solids != null ? Rows(raw, "colliders").Select(ReadCollider).Where(c => c != null).Select(c => c!).ToList() : null,
            DragModel = SnapshotDict.GetString(raw, "dragModel") ?? "none",
            Resources = Rows(raw, "resources").Select(r => new EditorResourceDensity
            {
                Name = SnapshotDict.GetString(r, "name") ?? "",
                Density = SnapshotDict.GetDouble(r, "density") ?? 0.0,
                DisplayName = SnapshotDict.GetString(r, "displayName"),
                SpecificHeatCapacity = SnapshotDict.GetDouble(r, "specificHeatCapacity"),
            }).ToList(),
            StackAttachments = Rows(raw, "stackAttachments").Select(r => new EditorStackAttachment
            {
                PartId = SnapshotDict.GetString(r, "partId") ?? "",
                Direction = SnapshotDict.GetVec3(r, "direction") ?? new Vec3(),
            }).ToList(),
            Engines = Rows(raw, "engines").Select(ReadEngine).ToList(),
            EngineModes = Row(raw, "engineModes") is { } modes ? ReadModes(modes) : null,
            LiftingSurface = Row(raw, "liftingSurface") is { } lift ? ReadLift(lift) : null,
            ReactionWheel = Row(raw, "reactionWheel") is { } wheel ? ReadWheel(wheel) : null,
            Rcs = Rows(raw, "rcs").Select(ReadRcs).ToList(),
            Parachute = Row(raw, "parachute") is { } chute ? ReadParachute(chute) : null,
            Canopies = raw.TryGetValue("canopies", out var canopies) && canopies != null ? Rows(raw, "canopies").Select(ReadCanopy).ToList() : null,
            Wheel = Row(raw, "wheel") is { } ground ? ReadGroundWheel(ground) : null,
            Power = Rows(raw, "power").Select(ReadPowerFlow).ToList(),
            Decoupler = SnapshotDict.GetBool(raw, "decoupler") ?? false,
            LaunchClamp = SnapshotDict.GetBool(raw, "launchClamp") ?? false,
        };

        private static EditorFairingPanels? ReadPanels(IDictionary<string, object?> raw) =>
            SnapshotDict.GetDouble(raw, "mass") is { } mass
                ? new EditorFairingPanels { Mass = mass, JettisonedByStage = SnapshotDict.GetBool(raw, "jettisonedByStage") ?? false }
                : null;

        /// <summary>A block missing any figure is no block: a zero in its place would read as a part that neither warms nor cools.</summary>
        private static EditorPartThermal? ReadThermal(IDictionary<string, object?> raw)
        {
            var figures = new[]
            {
                "thermalMassModifier", "skinThermalMassModifier", "skinMassPerArea", "heatConductivity",
                "skinInternalConductionMult", "skinSkinConductionMult", "heatConvectiveConstant",
                "emissiveConstant", "absorptiveConstant",
            }.Select(key => SnapshotDict.GetDouble(raw, key)).ToArray();
            if (figures.Any(f => f == null))
            {
                return null;
            }

            return new EditorPartThermal
            {
                ThermalMassModifier = figures[0]!.Value,
                SkinThermalMassModifier = figures[1]!.Value,
                SkinMassPerArea = figures[2]!.Value,
                HeatConductivity = figures[3]!.Value,
                SkinInternalConductionMult = figures[4]!.Value,
                SkinSkinConductionMult = figures[5]!.Value,
                HeatConvectiveConstant = figures[6]!.Value,
                EmissiveConstant = figures[7]!.Value,
                AbsorptiveConstant = figures[8]!.Value,
                ShieldedFromAirstream = SnapshotDict.GetBool(raw, "shieldedFromAirstream") ?? false,
                Ablator = Row(raw, "ablator") is { } ablator ? ReadAblator(ablator) : null,
            };
        }

        private static EditorAblator? ReadAblator(IDictionary<string, object?> raw)
        {
            var resource = SnapshotDict.GetString(raw, "resource");
            var figures = new[] { "lossExp", "lossConst", "pyrolysisLossFactor", "ablationTempThresh", "reentryConductivity" }
                .Select(key => SnapshotDict.GetDouble(raw, key)).ToArray();
            if (string.IsNullOrEmpty(resource) || figures.Any(f => f == null))
            {
                return null;
            }

            return new EditorAblator
            {
                Resource = resource!,
                LossExp = figures[0]!.Value,
                LossConst = figures[1]!.Value,
                PyrolysisLossFactor = figures[2]!.Value,
                AblationTempThresh = figures[3]!.Value,
                ReentryConductivity = figures[4]!.Value,
                NodeName = SnapshotDict.GetString(raw, "nodeName"),
                NodeDirection = SnapshotDict.GetVec3(raw, "nodeDirection"),
            };
        }

        /// <summary>A shroud with no bare cube says nothing about what the part becomes, so it is no shroud.</summary>
        private static EditorShroud? ReadShroud(IDictionary<string, object?> raw) =>
            Row(raw, "bareDragCube") is { } row && ReadCube(row) is { } bare
                ? new EditorShroud
                {
                    BareDragCube = bare,
                    BelowPartId = SnapshotDict.GetString(raw, "belowPartId"),
                    JettisonedByStage = SnapshotDict.GetBool(raw, "jettisonedByStage") ?? false,
                }
                : null;

        /// <summary>A cube with other than six values for any face is no cube: a half-read one would shift every face after it.</summary>
        private static EditorDragCube? ReadCube(IDictionary<string, object?> raw)
        {
            var area = SnapshotDict.GetDoubleArray(raw, "area");
            var drag = SnapshotDict.GetDoubleArray(raw, "drag");
            var depth = SnapshotDict.GetDoubleArray(raw, "depth");
            if (area == null || drag == null || depth == null || area.Length != 6 || drag.Length != 6 || depth.Length != 6)
            {
                return null;
            }

            var center = SnapshotDict.GetDoubleArray(raw, "center");
            var size = SnapshotDict.GetDoubleArray(raw, "size");
            var boxed = center != null && size != null && center.Length == 3 && size.Length == 3;
            return new EditorDragCube
            {
                Area = area.ToList(),
                Drag = drag.ToList(),
                Depth = depth.ToList(),
                Center = boxed ? center!.ToList() : null,
                Size = boxed ? size!.ToList() : null,
            };
        }

        /// <summary>Modes missing any of their figures are no modes: a zero in one's place would name an engine nobody chose.</summary>
        private static EditorEngineModes? ReadModes(IDictionary<string, object?> raw) =>
            SnapshotDict.GetInt(raw, "selected") is { } selected
            && SnapshotDict.GetInt(raw, "other") is { } other
            && SnapshotDict.GetBool(raw, "switchesItself") is { } switches
                ? new EditorEngineModes { Selected = selected, Other = other, SwitchesItself = switches }
                : null;

        private static EditorEngine ReadEngine(IDictionary<string, object?> raw) => new EditorEngine
        {
            MaxThrust = SnapshotDict.GetDouble(raw, "maxThrust") ?? 0.0,
            ThrustPercentage = SnapshotDict.GetDouble(raw, "thrustPercentage") ?? 0.0,
            ThrottleLocked = SnapshotDict.GetBool(raw, "throttleLocked") ?? false,
            Propellants = Rows(raw, "propellants").Select(r => new EditorPropellant
            {
                Name = SnapshotDict.GetString(r, "name") ?? "",
                Ratio = SnapshotDict.GetDouble(r, "ratio") ?? 0.0,
            }).ToList(),
            IspCurve = Rows(raw, "ispCurve").Select(ReadCurveKey).ToList(),
            GimbalRange = SnapshotDict.GetDouble(raw, "gimbalRange") ?? 0.0,
            GimbalPosition = SnapshotDict.GetVec3(raw, "gimbalPosition"),
            GimbalAxisX = SnapshotDict.GetVec3(raw, "gimbalAxisX"),
            GimbalAxisY = SnapshotDict.GetVec3(raw, "gimbalAxisY"),
            GimbalRangeXPositive = SnapshotDict.GetDouble(raw, "gimbalRangeXPositive"),
            GimbalRangeXNegative = SnapshotDict.GetDouble(raw, "gimbalRangeXNegative"),
            GimbalRangeYPositive = SnapshotDict.GetDouble(raw, "gimbalRangeYPositive"),
            GimbalRangeYNegative = SnapshotDict.GetDouble(raw, "gimbalRangeYNegative"),
            GimbalLimiter = SnapshotDict.GetDouble(raw, "gimbalLimiter"),
            GimbalLock = SnapshotDict.GetBool(raw, "gimbalLock"),
            GimbalResponseSpeed = SnapshotDict.GetDouble(raw, "gimbalResponseSpeed"),
            ThrustPosition = SnapshotDict.GetVec3(raw, "thrustPosition") ?? new Vec3(),
            ThrustDirection = SnapshotDict.GetVec3(raw, "thrustDirection") ?? new Vec3(),
            RestThrustPosition = SnapshotDict.GetVec3(raw, "restThrustPosition"),
            RestThrustDirection = SnapshotDict.GetVec3(raw, "restThrustDirection"),
            AtmCurve = Rows(raw, "atmCurve").Select(ReadCurveKey).ToList(),
            VelCurve = Rows(raw, "velCurve").Select(ReadCurveKey).ToList(),
            FlameoutFlow = SnapshotDict.GetDouble(raw, "flameoutFlow"),
            AccelerationSpeed = SnapshotDict.GetDouble(raw, "accelerationSpeed"),
            DecelerationSpeed = SnapshotDict.GetDouble(raw, "decelerationSpeed"),
        };

        private static EditorCurveKey ReadCurveKey(IDictionary<string, object?> raw) => new EditorCurveKey
        {
            Time = SnapshotDict.GetDouble(raw, "time") ?? 0.0,
            Value = SnapshotDict.GetDouble(raw, "value") ?? 0.0,
            InTangent = SnapshotDict.GetDouble(raw, "inTangent") ?? 0.0,
            OutTangent = SnapshotDict.GetDouble(raw, "outTangent") ?? 0.0,
        };

        private static EditorLiftingSurface ReadLift(IDictionary<string, object?> raw) => new EditorLiftingSurface
        {
            DeflectionLiftCoeff = SnapshotDict.GetDouble(raw, "deflectionLiftCoeff") ?? 0.0,
            Normal = SnapshotDict.GetVec3(raw, "normal") ?? new Vec3(),
            UseInternalDragModel = SnapshotDict.GetBool(raw, "useInternalDragModel") ?? false,
            CtrlSurfaceRange = SnapshotDict.GetDouble(raw, "ctrlSurfaceRange"),
            CtrlSurfaceArea = SnapshotDict.GetDouble(raw, "ctrlSurfaceArea"),
            IgnorePitch = SnapshotDict.GetBool(raw, "ignorePitch"),
            LiftCurve = SnapshotDict.GetString(raw, "liftCurve"),
            Omnidirectional = SnapshotDict.GetBool(raw, "omnidirectional"),
            PerpendicularOnly = SnapshotDict.GetBool(raw, "perpendicularOnly"),
            DisableBodyLift = SnapshotDict.GetBool(raw, "disableBodyLift"),
            CoveringPartId = SnapshotDict.GetString(raw, "coveringPartId"),
            Airbrake = Row(raw, "airbrake") is { } flap ? ReadAirbrake(flap) : null,
        };

        private static EditorAirbrake ReadAirbrake(IDictionary<string, object?> raw) => new EditorAirbrake
        {
            RetractedNormal = SnapshotDict.GetVec3(raw, "retractedNormal") ?? new Vec3(),
            DeployedNormal = SnapshotDict.GetVec3(raw, "deployedNormal") ?? new Vec3(),
            Deployed = SnapshotDict.GetBool(raw, "deployed") ?? false,
        };

        private static EditorWheel ReadGroundWheel(IDictionary<string, object?> raw) => new EditorWheel
        {
            Radius = SnapshotDict.GetDouble(raw, "radius") ?? 0.0,
            Centre = SnapshotDict.GetVec3(raw, "centre") ?? new Vec3(),
            BrakeTorque = SnapshotDict.GetDouble(raw, "brakeTorque"),
            Deployed = SnapshotDict.GetBool(raw, "deployed") ?? true,
            DeploySeconds = SnapshotDict.GetDouble(raw, "deploySeconds"),
            RetractSeconds = SnapshotDict.GetDouble(raw, "retractSeconds"),
        };

        private static EditorRcs ReadRcs(IDictionary<string, object?> raw) => new EditorRcs
        {
            ThrusterPower = SnapshotDict.GetDouble(raw, "thrusterPower") ?? 0.0,
            ThrustPercentage = SnapshotDict.GetDouble(raw, "thrustPercentage") ?? 100.0,
            FullThrust = SnapshotDict.GetBool(raw, "fullThrust") ?? false,
            FullThrustMin = SnapshotDict.GetDouble(raw, "fullThrustMin") ?? 0.0,
            Propellants = Rows(raw, "propellants").Select(r => new EditorPropellant
            {
                Name = SnapshotDict.GetString(r, "name") ?? "",
                Ratio = SnapshotDict.GetDouble(r, "ratio") ?? 0.0,
            }).ToList(),
            IspCurve = Rows(raw, "ispCurve").Select(ReadCurveKey).ToList(),
            ThrusterDirections = Vectors(raw, "thrusterDirections").ToList(),
        };

        private static IEnumerable<Vec3> Vectors(IDictionary<string, object?> raw, string key)
        {
            if (raw.TryGetValue(key, out var value) && value is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    yield return SnapshotDict.GetVec3(new Dictionary<string, object?> { ["v"] = entry }, "v") ?? new Vec3();
                }
            }
        }

        /// <summary>The game states a reaction wheel's torque in kilonewton metres.</summary>
        private const double NewtonMetresPerKilonewtonMetre = 1000.0;

        private static EditorReactionWheel ReadWheel(IDictionary<string, object?> raw) => new EditorReactionWheel
        {
            PitchTorque = (SnapshotDict.GetDouble(raw, "pitchTorque") ?? 0.0) * NewtonMetresPerKilonewtonMetre,
            YawTorque = (SnapshotDict.GetDouble(raw, "yawTorque") ?? 0.0) * NewtonMetresPerKilonewtonMetre,
            RollTorque = (SnapshotDict.GetDouble(raw, "rollTorque") ?? 0.0) * NewtonMetresPerKilonewtonMetre,
        };

        private static EditorPowerFlow ReadPowerFlow(IDictionary<string, object?> raw) => new EditorPowerFlow
        {
            Module = SnapshotDict.GetString(raw, "module") ?? "",
            Kind = SnapshotDict.GetString(raw, "kind") ?? "",
            Rate = SnapshotDict.GetDouble(raw, "rate") ?? 0.0,
            OnByDefault = SnapshotDict.GetBool(raw, "onByDefault") ?? false,
            Demand = SnapshotDict.GetString(raw, "demand") ?? "constant",
            Panel = Row(raw, "panel") is { } panel ? ReadSolarPanel(panel) : null,
        };

        private static EditorSolarPanel ReadSolarPanel(IDictionary<string, object?> raw) => new EditorSolarPanel
        {
            Shape = SnapshotDict.GetString(raw, "shape") ?? "flat",
            Tracking = SnapshotDict.GetBool(raw, "tracking") ?? false,
            Normal = SnapshotDict.GetVec3(raw, "normal") ?? new Vec3(),
            SunCurve = Rows(raw, "sunCurve").Select(ReadCurveKey).ToList(),
            RatedDistance = SnapshotDict.GetDouble(raw, "ratedDistance"),
            SunRay = Row(raw, "sunRay") is { } ray && SnapshotDict.GetVec3(ray, "origin") is { } origin
                ? new EditorPanelSunRay
                {
                    Origin = origin,
                    Offset = SnapshotDict.GetDouble(ray, "offset") ?? 0.0,
                    PivotOrigin = SnapshotDict.GetVec3(ray, "pivotOrigin"),
                    PivotAxis = SnapshotDict.GetVec3(ray, "pivotAxis"),
                }
                : null,
        };

        /* A collider's points arrive as plain floats and leave packed, so a craft's shapes cost the wire a fraction of what its figures do. */
        private static PartShapeMesh? ReadCollider(IDictionary<string, object?> raw) =>
            raw.TryGetValue("positions", out var p) && p is float[] positions && raw.TryGetValue("triangles", out var t) && t is int[] triangles
                ? PartShapeWire.Pack(new PartShapeWire.Mesh(SnapshotDict.GetString(raw, "key") ?? "", true, positions, triangles, triangles.Length / 3))
                : null;

        private static EditorParachute ReadParachute(IDictionary<string, object?> raw) => new EditorParachute
        {
            MinAirPressureToOpen = SnapshotDict.GetDouble(raw, "minAirPressureToOpen") ?? 0.0,
            DeployAltitude = SnapshotDict.GetDouble(raw, "deployAltitude") ?? 0.0,
            SemiDeployed = Row(raw, "semiDeployed") is { } semi ? ReadCube(semi) : null,
            Deployed = Row(raw, "deployed") is { } full ? ReadCube(full) : null,
            Opening = Row(raw, "opening") is { } opening ? ReadOpening(opening) : null,
            ChuteMaxTemp = SnapshotDict.GetDouble(raw, "chuteMaxTemp"),
            SafeMult = SnapshotDict.GetDouble(raw, "safeMult"),
            MachHeatMultBase = SnapshotDict.GetDouble(raw, "machHeatMultBase"),
            MachHeatMultScalar = SnapshotDict.GetDouble(raw, "machHeatMultScalar"),
            MachHeatMultPow = SnapshotDict.GetDouble(raw, "machHeatMultPow"),
            AutomateSafeDeploy = SnapshotDict.GetDouble(raw, "automateSafeDeploy"),
        };

        private static EditorCanopyOpening? ReadOpening(IDictionary<string, object?> raw) =>
            SnapshotDict.GetDouble(raw, "semiDeploySeconds") is { } semi
            && SnapshotDict.GetDouble(raw, "deploySeconds") is { } full
            && SnapshotDict.GetDouble(raw, "curve") is { } curve
                ? new EditorCanopyOpening { SemiDeploySeconds = semi, DeploySeconds = full, Curve = curve }
                : null;

        private static EditorCanopy ReadCanopy(IDictionary<string, object?> raw) => new EditorCanopy
        {
            DragCoefficient = SnapshotDict.GetDouble(raw, "dragCoefficient"),
            PartOpenArea = SnapshotDict.GetDouble(raw, "partOpenArea"),
            OpenArea = SnapshotDict.GetDouble(raw, "openArea"),
            PartOpenSeconds = SnapshotDict.GetDouble(raw, "partOpenSeconds"),
            OpenSeconds = SnapshotDict.GetDouble(raw, "openSeconds"),
            MinAirPressureToOpen = SnapshotDict.GetDouble(raw, "minAirPressureToOpen"),
            OpensBelow = SnapshotDict.GetDouble(raw, "opensBelow"),
            DeployAltitude = SnapshotDict.GetDouble(raw, "deployAltitude"),
            CutAltitude = SnapshotDict.GetDouble(raw, "cutAltitude"),
            DelaySeconds = SnapshotDict.GetDouble(raw, "delaySeconds"),
            DescendingOnly = SnapshotDict.GetBool(raw, "descendingOnly"),
        };

        /// <summary>
        /// The altitude, pressure and temperature rows travel as three lists of one
        /// length. Rows past the shortest list are dropped so the three always line up.
        /// </summary>
        private static EditorAtmosphere ReadAtmosphere(IDictionary<string, object?> raw)
        {
            var altitude = SnapshotDict.GetDoubleArray(raw, "altitude") ?? new double[0];
            var pressure = SnapshotDict.GetDoubleArray(raw, "pressure") ?? new double[0];
            var temperature = SnapshotDict.GetDoubleArray(raw, "temperature") ?? new double[0];
            var rows = new[] { altitude.Length, pressure.Length, temperature.Length }.Min();
            return new EditorAtmosphere
            {
                Depth = SnapshotDict.GetDouble(raw, "depth") ?? 0.0,
                MolarMass = SnapshotDict.GetDouble(raw, "molarMass") ?? 0.0,
                AdiabaticIndex = SnapshotDict.GetDouble(raw, "adiabaticIndex") ?? 0.0,
                Altitude = altitude.Take(rows).ToList(),
                Pressure = pressure.Take(rows).ToList(),
                Temperature = temperature.Take(rows).ToList(),
                ConvectionMultiplier = SnapshotDict.GetDouble(raw, "convectionMultiplier"),
                ShockTemperatureMultiplier = SnapshotDict.GetDouble(raw, "shockTemperatureMultiplier"),
                ReentryHeatScale = SnapshotDict.GetDouble(raw, "reentryHeatScale"),
            };
        }

        private static IDictionary<string, object?>? Row(IDictionary<string, object?> raw, string key) =>
            raw.TryGetValue(key, out var value) ? value as IDictionary<string, object?> : null;

        private static IEnumerable<IDictionary<string, object?>> Rows(IDictionary<string, object?> raw, string key)
        {
            if (raw.TryGetValue(key, out var value) && value is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    if (entry is IDictionary<string, object?> row)
                    {
                        yield return row;
                    }
                }
            }
        }

        private static Dictionary<string, object?> ToWire(EditorPhysics physics) => new Dictionary<string, object?>
        {
            ["revision"] = physics.Revision,
            ["rootPartId"] = physics.RootPartId,
            ["aerodynamics"] = physics.Aerodynamics,
            ["parts"] = physics.Parts.Select(p => (object?)ToWire(p)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(VesselFlightModel model) => new Dictionary<string, object?>
        {
            ["rootPartId"] = model.RootPartId,
            ["aerodynamics"] = model.Aerodynamics,
            ["parts"] = model.Parts.Select(p => (object?)ToWire(p)).ToList(),
            ["bodyName"] = model.BodyName,
            ["atmosphere"] = model.Atmosphere != null ? ToWire(model.Atmosphere) : null,
            ["meta"] = new Dictionary<string, object?> { ["source"] = model.Meta.Source },
        };

        private static Dictionary<string, object?> ToWire(EditorPartPhysics part) => new Dictionary<string, object?>
        {
            ["id"] = part.Id,
            ["rotation"] = new List<double>(part.Rotation),
            ["crossfeed"] = part.Crossfeed,
            ["angularDrag"] = part.AngularDrag,
            ["crashTolerance"] = part.CrashTolerance,
            ["bodyLiftMultiplier"] = part.BodyLiftMultiplier,
            ["bodyLiftProviderPartId"] = part.BodyLiftProviderPartId,
            ["thermal"] = part.Thermal != null ? ToWire(part.Thermal) : null,
            ["shieldedBy"] = part.ShieldedBy?.Select(id => (object?)id).ToList(),
            ["fairingPanels"] = part.FairingPanels != null ? ToWire(part.FairingPanels) : null,
            ["centreOfMassOffset"] = VesselPartsViewProvider.ToWire(part.CentreOfMassOffset),
            ["inertia"] = part.Inertia != null ? new List<double>(part.Inertia) : null,
            ["centreOfPressureOffset"] = VesselPartsViewProvider.ToWire(part.CentreOfPressureOffset),
            ["centreOfLiftOffset"] = VesselPartsViewProvider.ToWire(part.CentreOfLiftOffset),
            ["dragCube"] = part.DragCube != null ? ToWire(part.DragCube) : null,
            ["shroud"] = part.Shroud != null ? ToWire(part.Shroud) : null,
            ["colliders"] = part.Colliders?.Select(c => (object?)PartShapeWire.ToWire(c)).ToList(),
            ["dragModel"] = part.DragModel,
            ["resources"] = part.Resources.Select(r => (object?)ToWire(r)).ToList(),
            ["stackAttachments"] = part.StackAttachments.Select(a => (object?)ToWire(a)).ToList(),
            ["engines"] = part.Engines.Select(e => (object?)ToWire(e)).ToList(),
            ["engineModes"] = part.EngineModes != null ? ToWire(part.EngineModes) : null,
            ["liftingSurface"] = part.LiftingSurface != null ? ToWire(part.LiftingSurface) : null,
            ["reactionWheel"] = part.ReactionWheel != null ? ToWire(part.ReactionWheel) : null,
            ["rcs"] = part.Rcs.Select(r => (object?)ToWire(r)).ToList(),
            ["parachute"] = part.Parachute != null ? ToWire(part.Parachute) : null,
            ["canopies"] = part.Canopies?.Select(c => (object?)ToWire(c)).ToList(),
            ["wheel"] = part.Wheel != null ? ToWire(part.Wheel) : null,
            ["power"] = part.Power.Select(p => (object?)ToWire(p)).ToList(),
            ["decoupler"] = part.Decoupler,
            ["launchClamp"] = part.LaunchClamp,
        };

        private static Dictionary<string, object?> ToWire(EditorShroud shroud) => new Dictionary<string, object?>
        {
            ["bareDragCube"] = ToWire(shroud.BareDragCube),
            ["belowPartId"] = shroud.BelowPartId,
            ["jettisonedByStage"] = shroud.JettisonedByStage,
        };

        private static Dictionary<string, object?> ToWire(EditorDragCube cube) => new Dictionary<string, object?>
        {
            ["area"] = new List<double>(cube.Area),
            ["drag"] = new List<double>(cube.Drag),
            ["depth"] = new List<double>(cube.Depth),
            ["center"] = cube.Center != null ? new List<double>(cube.Center) : null,
            ["size"] = cube.Size != null ? new List<double>(cube.Size) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorResourceDensity resource) => new Dictionary<string, object?>
        {
            ["name"] = resource.Name,
            ["density"] = resource.Density,
            ["displayName"] = resource.DisplayName,
            ["specificHeatCapacity"] = resource.SpecificHeatCapacity,
        };

        private static Dictionary<string, object?> ToWire(EditorPartThermal thermal) => new Dictionary<string, object?>
        {
            ["thermalMassModifier"] = thermal.ThermalMassModifier,
            ["skinThermalMassModifier"] = thermal.SkinThermalMassModifier,
            ["skinMassPerArea"] = thermal.SkinMassPerArea,
            ["heatConductivity"] = thermal.HeatConductivity,
            ["skinInternalConductionMult"] = thermal.SkinInternalConductionMult,
            ["skinSkinConductionMult"] = thermal.SkinSkinConductionMult,
            ["heatConvectiveConstant"] = thermal.HeatConvectiveConstant,
            ["emissiveConstant"] = thermal.EmissiveConstant,
            ["absorptiveConstant"] = thermal.AbsorptiveConstant,
            ["shieldedFromAirstream"] = thermal.ShieldedFromAirstream,
            ["ablator"] = thermal.Ablator != null ? ToWire(thermal.Ablator) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorAblator ablator) => new Dictionary<string, object?>
        {
            ["resource"] = ablator.Resource,
            ["lossExp"] = ablator.LossExp,
            ["lossConst"] = ablator.LossConst,
            ["pyrolysisLossFactor"] = ablator.PyrolysisLossFactor,
            ["ablationTempThresh"] = ablator.AblationTempThresh,
            ["reentryConductivity"] = ablator.ReentryConductivity,
            ["nodeName"] = ablator.NodeName,
            ["nodeDirection"] = ablator.NodeDirection is { } d ? VesselPartsViewProvider.ToWire(d) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorStackAttachment attachment) => new Dictionary<string, object?>
        {
            ["partId"] = attachment.PartId,
            ["direction"] = VesselPartsViewProvider.ToWire(attachment.Direction),
        };

        private static Dictionary<string, object?> ToWire(EditorEngineModes modes) => new Dictionary<string, object?>
        {
            ["selected"] = modes.Selected,
            ["other"] = modes.Other,
            ["switchesItself"] = modes.SwitchesItself,
        };

        private static Dictionary<string, object?> ToWire(EditorEngine engine) => new Dictionary<string, object?>
        {
            ["maxThrust"] = engine.MaxThrust,
            ["thrustPercentage"] = engine.ThrustPercentage,
            ["throttleLocked"] = engine.ThrottleLocked,
            ["propellants"] = engine.Propellants.Select(p => (object?)ToWire(p)).ToList(),
            ["ispCurve"] = engine.IspCurve.Select(k => (object?)ToWire(k)).ToList(),
            ["gimbalRange"] = engine.GimbalRange,
            ["gimbalPosition"] = engine.GimbalPosition is { } pivot ? VesselPartsViewProvider.ToWire(pivot) : null,
            ["gimbalAxisX"] = engine.GimbalAxisX is { } axisX ? VesselPartsViewProvider.ToWire(axisX) : null,
            ["gimbalAxisY"] = engine.GimbalAxisY is { } axisY ? VesselPartsViewProvider.ToWire(axisY) : null,
            ["gimbalRangeXPositive"] = engine.GimbalRangeXPositive,
            ["gimbalRangeXNegative"] = engine.GimbalRangeXNegative,
            ["gimbalRangeYPositive"] = engine.GimbalRangeYPositive,
            ["gimbalRangeYNegative"] = engine.GimbalRangeYNegative,
            ["gimbalLimiter"] = engine.GimbalLimiter,
            ["gimbalLock"] = engine.GimbalLock,
            ["gimbalResponseSpeed"] = engine.GimbalResponseSpeed,
            ["thrustPosition"] = VesselPartsViewProvider.ToWire(engine.ThrustPosition),
            ["thrustDirection"] = VesselPartsViewProvider.ToWire(engine.ThrustDirection),
            ["restThrustPosition"] = engine.RestThrustPosition is { } restAt ? VesselPartsViewProvider.ToWire(restAt) : null,
            ["restThrustDirection"] = engine.RestThrustDirection is { } restPush ? VesselPartsViewProvider.ToWire(restPush) : null,
            ["atmCurve"] = engine.AtmCurve.Select(k => (object?)ToWire(k)).ToList(),
            ["velCurve"] = engine.VelCurve.Select(k => (object?)ToWire(k)).ToList(),
            ["flameoutFlow"] = engine.FlameoutFlow,
            ["accelerationSpeed"] = engine.AccelerationSpeed,
            ["decelerationSpeed"] = engine.DecelerationSpeed,
        };

        private static Dictionary<string, object?> ToWire(EditorPropellant propellant) => new Dictionary<string, object?>
        {
            ["name"] = propellant.Name,
            ["ratio"] = propellant.Ratio,
        };

        private static Dictionary<string, object?> ToWire(EditorCurveKey key) => new Dictionary<string, object?>
        {
            ["time"] = key.Time,
            ["value"] = key.Value,
            ["inTangent"] = key.InTangent,
            ["outTangent"] = key.OutTangent,
        };

        private static Dictionary<string, object?> ToWire(EditorLiftingSurface surface) => new Dictionary<string, object?>
        {
            ["deflectionLiftCoeff"] = surface.DeflectionLiftCoeff,
            ["normal"] = VesselPartsViewProvider.ToWire(surface.Normal),
            ["useInternalDragModel"] = surface.UseInternalDragModel,
            ["ctrlSurfaceRange"] = surface.CtrlSurfaceRange,
            ["ctrlSurfaceArea"] = surface.CtrlSurfaceArea,
            ["ignorePitch"] = surface.IgnorePitch,
            ["liftCurve"] = surface.LiftCurve,
            ["omnidirectional"] = surface.Omnidirectional,
            ["perpendicularOnly"] = surface.PerpendicularOnly,
            ["disableBodyLift"] = surface.DisableBodyLift,
            ["coveringPartId"] = surface.CoveringPartId,
            ["airbrake"] = surface.Airbrake != null ? ToWire(surface.Airbrake) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorAirbrake flap) => new Dictionary<string, object?>
        {
            ["retractedNormal"] = VesselPartsViewProvider.ToWire(flap.RetractedNormal),
            ["deployedNormal"] = VesselPartsViewProvider.ToWire(flap.DeployedNormal),
            ["deployed"] = flap.Deployed,
        };

        private static Dictionary<string, object?> ToWire(EditorPowerFlow flow) => new Dictionary<string, object?>
        {
            ["module"] = flow.Module,
            ["kind"] = flow.Kind,
            ["rate"] = flow.Rate,
            ["onByDefault"] = flow.OnByDefault,
            ["demand"] = flow.Demand,
            ["panel"] = flow.Panel != null ? ToWire(flow.Panel) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorSolarPanel panel) => new Dictionary<string, object?>
        {
            ["shape"] = panel.Shape,
            ["tracking"] = panel.Tracking,
            ["normal"] = VesselPartsViewProvider.ToWire(panel.Normal),
            ["sunCurve"] = panel.SunCurve.Select(k => (object?)ToWire(k)).ToList(),
            ["ratedDistance"] = panel.RatedDistance,
            ["sunRay"] = panel.SunRay != null ? ToWire(panel.SunRay) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorPanelSunRay ray) => new Dictionary<string, object?>
        {
            ["origin"] = VesselPartsViewProvider.ToWire(ray.Origin),
            ["offset"] = ray.Offset,
            ["pivotOrigin"] = ray.PivotOrigin != null ? VesselPartsViewProvider.ToWire(ray.PivotOrigin) : null,
            ["pivotAxis"] = ray.PivotAxis != null ? VesselPartsViewProvider.ToWire(ray.PivotAxis) : null,
        };

        private static Dictionary<string, object?> ToWire(EditorWheel wheel) => new Dictionary<string, object?>
        {
            ["radius"] = wheel.Radius,
            ["centre"] = VesselPartsViewProvider.ToWire(wheel.Centre),
            ["brakeTorque"] = wheel.BrakeTorque,
            ["deployed"] = wheel.Deployed,
            ["deploySeconds"] = wheel.DeploySeconds,
            ["retractSeconds"] = wheel.RetractSeconds,
        };

        private static Dictionary<string, object?> ToWire(EditorRcs rcs) => new Dictionary<string, object?>
        {
            ["thrusterPower"] = rcs.ThrusterPower,
            ["thrustPercentage"] = rcs.ThrustPercentage,
            ["fullThrust"] = rcs.FullThrust,
            ["fullThrustMin"] = rcs.FullThrustMin,
            ["propellants"] = rcs.Propellants.Select(p => (object?)ToWire(p)).ToList(),
            ["ispCurve"] = rcs.IspCurve.Select(k => (object?)ToWire(k)).ToList(),
            ["thrusterDirections"] = rcs.ThrusterDirections.Select(d => (object?)VesselPartsViewProvider.ToWire(d)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(EditorReactionWheel wheel) => new Dictionary<string, object?>
        {
            ["pitchTorque"] = wheel.PitchTorque,
            ["yawTorque"] = wheel.YawTorque,
            ["rollTorque"] = wheel.RollTorque,
        };

        private static Dictionary<string, object?> ToWire(EditorFairingPanels panels) => new Dictionary<string, object?>
        {
            ["mass"] = panels.Mass,
            ["jettisonedByStage"] = panels.JettisonedByStage,
        };

        private static Dictionary<string, object?> ToWire(EditorParachute chute) => new Dictionary<string, object?>
        {
            ["minAirPressureToOpen"] = chute.MinAirPressureToOpen,
            ["deployAltitude"] = chute.DeployAltitude,
            ["semiDeployed"] = chute.SemiDeployed != null ? ToWire(chute.SemiDeployed) : null,
            ["deployed"] = chute.Deployed != null ? ToWire(chute.Deployed) : null,
            ["opening"] = chute.Opening != null ? ToWire(chute.Opening) : null,
            ["chuteMaxTemp"] = chute.ChuteMaxTemp,
            ["safeMult"] = chute.SafeMult,
            ["machHeatMultBase"] = chute.MachHeatMultBase,
            ["machHeatMultScalar"] = chute.MachHeatMultScalar,
            ["machHeatMultPow"] = chute.MachHeatMultPow,
            ["automateSafeDeploy"] = chute.AutomateSafeDeploy,
        };

        private static Dictionary<string, object?> ToWire(EditorCanopyOpening opening) => new Dictionary<string, object?>
        {
            ["semiDeploySeconds"] = opening.SemiDeploySeconds,
            ["deploySeconds"] = opening.DeploySeconds,
            ["curve"] = opening.Curve,
        };

        private static Dictionary<string, object?> ToWire(EditorCanopy canopy) => new Dictionary<string, object?>
        {
            ["dragCoefficient"] = canopy.DragCoefficient,
            ["partOpenArea"] = canopy.PartOpenArea,
            ["openArea"] = canopy.OpenArea,
            ["partOpenSeconds"] = canopy.PartOpenSeconds,
            ["openSeconds"] = canopy.OpenSeconds,
            ["minAirPressureToOpen"] = canopy.MinAirPressureToOpen,
            ["opensBelow"] = canopy.OpensBelow,
            ["deployAltitude"] = canopy.DeployAltitude,
            ["cutAltitude"] = canopy.CutAltitude,
            ["delaySeconds"] = canopy.DelaySeconds,
            ["descendingOnly"] = canopy.DescendingOnly,
        };

        private static Dictionary<string, object?> ToWire(EditorLaunch launch) => new Dictionary<string, object?>
        {
            ["siteName"] = launch.SiteName,
            ["latitude"] = launch.Latitude,
            ["longitude"] = launch.Longitude,
            ["altitude"] = launch.Altitude,
            ["bodyName"] = launch.BodyName,
            ["atmosphere"] = launch.Atmosphere != null ? ToWire(launch.Atmosphere) : null,
            ["heading"] = launch.Heading,
        };

        private static Dictionary<string, object?> ToWire(EditorAtmosphere air) => new Dictionary<string, object?>
        {
            ["depth"] = air.Depth,
            ["molarMass"] = air.MolarMass,
            ["adiabaticIndex"] = air.AdiabaticIndex,
            ["altitude"] = new List<double>(air.Altitude),
            ["pressure"] = new List<double>(air.Pressure),
            ["temperature"] = new List<double>(air.Temperature),
            ["convectionMultiplier"] = air.ConvectionMultiplier,
            ["shockTemperatureMultiplier"] = air.ShockTemperatureMultiplier,
            ["reentryHeatScale"] = air.ReentryHeatScale,
        };
    }
}
