using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>The payloads of the flight-model figures and the launch site: exact keys, and the rules for a cube or a table that is not whole.</summary>
    public class EditorPhysicsViewProviderTests
    {
        private static double[] Six(double v) => Enumerable.Repeat(v, 6).ToArray();

        private static Dictionary<string, object?> Cube() => new Dictionary<string, object?>
        {
            ["area"] = Six(1),
            ["drag"] = Six(0.5),
            ["depth"] = Six(2),
            ["center"] = new[] { 0.0, 0.25, 0.0 },
            ["size"] = new[] { 1.25, 1.5, 1.25 },
        };

        private static Dictionary<string, object?> FullPart() => new Dictionary<string, object?>
        {
            ["id"] = "11",
            ["rotation"] = new double[] { 0, 0, 0, 1 },
            ["crossfeed"] = false,
            ["angularDrag"] = 2.0,
            ["crashTolerance"] = 12.0,
            ["bodyLiftMultiplier"] = 1.0,
            ["thermal"] = Thermal(),
            ["shieldedBy"] = new List<object?> { "14" },
            ["fairingPanels"] = new Dictionary<string, object?> { ["mass"] = 0.51, ["jettisonedByStage"] = true },
            ["shroud"] = new Dictionary<string, object?> { ["bareDragCube"] = Cube(), ["belowPartId"] = "12", ["jettisonedByStage"] = true },
            ["centreOfMassOffset"] = new double[] { 0, 0.1, 0 },
            ["inertia"] = new double[] { 0.4, 0.2, 0.4, 0, 0, 0.01 },
            ["centreOfPressureOffset"] = new double[] { 0, 0, 0 },
            ["centreOfLiftOffset"] = new double[] { 0, 0, 0 },
            ["dragCube"] = Cube(),
            ["resources"] = new List<object?> { new Dictionary<string, object?> { ["name"] = "LiquidFuel", ["density"] = 0.005, ["displayName"] = "Liquid Fuel", ["specificHeatCapacity"] = 2010.0 } },
            ["stackAttachments"] = new List<object?> { new Dictionary<string, object?> { ["partId"] = "12", ["direction"] = new double[] { 0, -1, 0 } } },
            ["engines"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["maxThrust"] = 215.0,
                    ["thrustPercentage"] = 100.0,
                    ["throttleLocked"] = false,
                    ["propellants"] = new List<object?> { new Dictionary<string, object?> { ["name"] = "LiquidFuel", ["ratio"] = 0.9 } },
                    ["ispCurve"] = new List<object?> { new Dictionary<string, object?> { ["time"] = 0.0, ["value"] = 320.0, ["inTangent"] = -1.0, ["outTangent"] = -2.0 } },
                    ["gimbalRange"] = 3.0,
                    ["gimbalPosition"] = new double[] { 0, -0.5, 0 },
                    ["gimbalAxisX"] = new double[] { 1, 0, 0 },
                    ["gimbalAxisY"] = new double[] { 0, 0, 1 },
                    ["gimbalRangeXPositive"] = 3.0,
                    ["gimbalRangeXNegative"] = 2.5,
                    ["gimbalRangeYPositive"] = 2.0,
                    ["gimbalRangeYNegative"] = 1.5,
                    ["gimbalLimiter"] = 50.0,
                    ["gimbalLock"] = true,
                    ["gimbalResponseSpeed"] = 30.0,
                    ["thrustPosition"] = new double[] { 0, -1, 0 },
                    ["thrustDirection"] = new double[] { 0, 1, 0 },
                    ["restThrustPosition"] = new double[] { 0, -0.9, 0 },
                    ["restThrustDirection"] = new double[] { 0, 0.8, 0.6 },
                    ["atmCurve"] = new List<object?> { new Dictionary<string, object?> { ["time"] = 0.0, ["value"] = 0.0, ["inTangent"] = 0.0, ["outTangent"] = 1.0 } },
                    ["velCurve"] = new List<object?> { new Dictionary<string, object?> { ["time"] = 0.0, ["value"] = 0.5, ["inTangent"] = 0.0, ["outTangent"] = 1.0 } },
                    ["accelerationSpeed"] = 0.3,
                    ["decelerationSpeed"] = 0.6,
                    ["flameoutFlow"] = 0.07,
                },
            },
            ["engineModes"] = new Dictionary<string, object?> { ["selected"] = 1, ["other"] = 0, ["switchesItself"] = true },
            ["liftingSurface"] = new Dictionary<string, object?>
            {
                ["deflectionLiftCoeff"] = 1.5,
                ["normal"] = new double[] { 0, 0, 1 },
                ["useInternalDragModel"] = true,
                ["ctrlSurfaceRange"] = 15.0,
                ["ctrlSurfaceArea"] = 1.0,
                ["ignorePitch"] = false,
                ["liftCurve"] = "CapsuleBottom",
                ["omnidirectional"] = false,
                ["perpendicularOnly"] = true,
                ["disableBodyLift"] = false,
                ["coveringPartId"] = "12",
                ["airbrake"] = new Dictionary<string, object?>
                {
                    ["retractedNormal"] = new double[] { 0, 0, 1 },
                    ["deployedNormal"] = new double[] { 0, 1, 0 },
                    ["deployed"] = true,
                },
            },
            ["bodyLiftProviderPartId"] = "12",
            ["wheel"] = new Dictionary<string, object?>
            {
                ["radius"] = 0.3,
                ["centre"] = new double[] { 0, -0.5, 0 },
                ["brakeTorque"] = 20.0,
                ["deployed"] = true,
                ["deploySeconds"] = 2.5,
                ["retractSeconds"] = 3.0,
            },
            ["reactionWheel"] = new Dictionary<string, object?> { ["pitchTorque"] = 5.0, ["yawTorque"] = 5.0, ["rollTorque"] = 5.0 },
            ["rcs"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["thrusterPower"] = 1.0,
                    ["thrustPercentage"] = 100.0,
                    ["fullThrust"] = true,
                    ["fullThrustMin"] = 0.2,
                    ["propellants"] = new List<object?> { new Dictionary<string, object?> { ["name"] = "MonoPropellant", ["ratio"] = 1.0 } },
                    ["ispCurve"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["time"] = 0.0, ["value"] = 240.0, ["inTangent"] = 0.0, ["outTangent"] = 0.0 },
                    },
                    ["thrusterDirections"] = new List<object?> { new double[] { 0, 1, 0 }, new double[] { 1, 0, 0 } },
                },
            },
            ["parachute"] = new Dictionary<string, object?>
            {
                ["minAirPressureToOpen"] = 0.01,
                ["deployAltitude"] = 500.0,
                ["semiDeployed"] = Cube(),
                ["deployed"] = Cube(),
                ["opening"] = new Dictionary<string, object?> { ["semiDeploySeconds"] = 1.97, ["deploySeconds"] = 8.47, ["curve"] = 2.5 },
                ["chuteMaxTemp"] = 650.0,
                ["safeMult"] = 0.95,
                ["machHeatMultBase"] = 1.0,
                ["machHeatMultScalar"] = 1.75,
                ["machHeatMultPow"] = 1.5,
                ["automateSafeDeploy"] = 1.0,
            },
            ["canopies"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["dragCoefficient"] = 1.25,
                    ["partOpenArea"] = 0.5,
                    ["openArea"] = 336.5,
                    ["partOpenSeconds"] = 2.0,
                    ["openSeconds"] = 6.0,
                    ["minAirPressureToOpen"] = 0.04,
                    ["opensBelow"] = null,
                    ["deployAltitude"] = 1000.0,
                    ["cutAltitude"] = null,
                    ["delaySeconds"] = 3.0,
                    ["descendingOnly"] = true,
                },
                new Dictionary<string, object?>(),
            },
            ["power"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["module"] = "ModuleDeployableSolarPanel",
                    ["kind"] = "solarPanel",
                    ["rate"] = 1.5,
                    ["onByDefault"] = true,
                    ["demand"] = "constant",
                    ["panel"] = new Dictionary<string, object?>
                    {
                        ["shape"] = "cylindrical",
                        ["tracking"] = false,
                        ["normal"] = new double[] { 0, 1, 0 },
                        ["sunCurve"] = new List<object?> { new Dictionary<string, object?> { ["time"] = 1.36e10, ["value"] = 1.0, ["inTangent"] = 0.0, ["outTangent"] = 0.0 } },
                        ["ratedDistance"] = 1.36e10,
                        ["sunRay"] = new Dictionary<string, object?>
                        {
                            ["origin"] = new double[] { -0.7, 0, 0.1 },
                            ["offset"] = 0.25,
                            ["pivotOrigin"] = new double[] { 0, 0, 0 },
                            ["pivotAxis"] = new double[] { 1, 0, 0 },
                        },
                    },
                },
                new Dictionary<string, object?> { ["module"] = "ModuleCommand", ["kind"] = "command", ["rate"] = -0.5, ["onByDefault"] = true, ["demand"] = "constant", ["panel"] = null },
            },
            ["decoupler"] = true,
            ["launchClamp"] = false,
            ["colliders"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["key"] = "collider",
                    ["positions"] = new float[] { 0, 0, 0, 2, 0, 0, 0, 4, 0, 0, 0, 8 },
                    ["triangles"] = new int[] { 0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3 },
                },
            },
        };

        private static Dictionary<string, object?> Thermal() => new Dictionary<string, object?>
        {
            ["thermalMassModifier"] = 1.0,
            ["skinThermalMassModifier"] = 1.0,
            ["skinMassPerArea"] = 2.0,
            ["heatConductivity"] = 0.001,
            ["skinInternalConductionMult"] = 1.0,
            ["skinSkinConductionMult"] = 1.0,
            ["heatConvectiveConstant"] = 1.0,
            ["emissiveConstant"] = 0.4,
            ["absorptiveConstant"] = 0.25,
            ["shieldedFromAirstream"] = false,
            ["ablator"] = new Dictionary<string, object?>
            {
                ["resource"] = "Ablator",
                ["lossExp"] = -10000.0,
                ["lossConst"] = 20.0,
                ["pyrolysisLossFactor"] = 10000.0,
                ["ablationTempThresh"] = 500.0,
                ["reentryConductivity"] = 0.01,
                ["nodeName"] = "bottom",
                ["nodeDirection"] = new[] { 0.0, -1.0, 0.0 },
            },
        };

        private static Dictionary<string, object?> Launch(bool air = true) => new Dictionary<string, object?>
        {
            ["siteName"] = "LaunchPad",
            ["latitude"] = -0.0972,
            ["longitude"] = -74.5575,
            ["altitude"] = 70.0,
            ["bodyName"] = "Kerbin",
            ["heading"] = 90.0,
            ["atmosphere"] = air
                ? new Dictionary<string, object?>
                {
                    ["depth"] = 70000.0,
                    ["molarMass"] = 0.0289644,
                    ["adiabaticIndex"] = 1.4,
                    ["altitude"] = new double[] { 0, 1000, 70000 },
                    ["pressure"] = new double[] { 101.3, 89.9, 0 },
                    ["temperature"] = new double[] { 300, 290, 0 },
                    ["convectionMultiplier"] = 1.0,
                    ["shockTemperatureMultiplier"] = 1.0,
                    ["reentryHeatScale"] = 1.0,
                }
                : null,
        };

        [Fact]
        public void PhysicsWireCarriesExactlyTheContractKeysAtEveryLevel()
        {
            var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
            {
                ["revision"] = 4,
                ["rootPartId"] = "11",
                ["aerodynamics"] = "far",
                ["parts"] = new List<object?> { FullPart() },
            })!;

            AssertKeys(typeof(EditorPhysics), wire);
            var part = Dict(Assert.Single((List<object?>)wire["parts"]!));
            AssertKeys(typeof(EditorPartPhysics), part);
            AssertKeys(typeof(EditorDragCube), Dict(part["dragCube"]));
            var thermal = Dict(part["thermal"]);
            AssertKeys(typeof(EditorPartThermal), thermal);
            AssertKeys(typeof(EditorAblator), Dict(thermal["ablator"]));
            Assert.Equal(new List<object?> { "14" }, part["shieldedBy"]);
            var panels = Dict(part["fairingPanels"]);
            AssertKeys(typeof(EditorFairingPanels), panels);
            var shroud = Dict(part["shroud"]);
            AssertKeys(typeof(EditorShroud), shroud);
            AssertKeys(typeof(EditorDragCube), Dict(shroud["bareDragCube"]));
            Assert.Equal("12", shroud["belowPartId"]);
            Assert.Equal(true, shroud["jettisonedByStage"]);
            Assert.Equal(0.51, panels["mass"]);
            Assert.Equal(true, panels["jettisonedByStage"]);
            Assert.Equal(0.25, thermal["absorptiveConstant"]);
            Assert.Equal(2010.0, Dict(Assert.Single((List<object?>)part["resources"]!))["specificHeatCapacity"]);
            AssertKeys(typeof(EditorResourceDensity), Dict(Assert.Single((List<object?>)part["resources"]!)));
            Assert.Equal("Liquid Fuel", Dict(Assert.Single((List<object?>)part["resources"]!))["displayName"]);
            AssertKeys(typeof(EditorStackAttachment), Dict(Assert.Single((List<object?>)part["stackAttachments"]!)));
            var engine = Dict(Assert.Single((List<object?>)part["engines"]!));
            AssertKeys(typeof(EditorEngine), engine);
            Assert.Equal(0.07, engine["flameoutFlow"]);
            var modes = Dict(part["engineModes"]);
            AssertKeys(typeof(EditorEngineModes), modes);
            Assert.Equal(1, modes["selected"]);
            Assert.Equal(0, modes["other"]);
            Assert.Equal(true, modes["switchesItself"]);
            AssertKeys(typeof(EditorPropellant), Dict(Assert.Single((List<object?>)engine["propellants"]!)));
            AssertKeys(typeof(EditorCurveKey), Dict(Assert.Single((List<object?>)engine["ispCurve"]!)));
            AssertKeys(typeof(EditorLiftingSurface), Dict(part["liftingSurface"]));
            AssertKeys(typeof(EditorAirbrake), Dict(Dict(part["liftingSurface"])["airbrake"]));
            AssertKeys(typeof(EditorReactionWheel), Dict(part["reactionWheel"]));
            var rcs = Dict(Assert.Single((List<object?>)part["rcs"]!));
            AssertKeys(typeof(EditorRcs), rcs);
            AssertKeys(typeof(EditorPropellant), Dict(Assert.Single((List<object?>)rcs["propellants"]!)));
            AssertKeys(typeof(EditorCurveKey), Dict(Assert.Single((List<object?>)rcs["ispCurve"]!)));
            Assert.Equal(2, ((List<object?>)rcs["thrusterDirections"]!).Count);
            AssertKeys(typeof(EditorWheel), Dict(part["wheel"]));
            Assert.Equal(2.5, Dict(part["wheel"])["deploySeconds"]);
            Assert.Equal(3.0, Dict(part["wheel"])["retractSeconds"]);
            AssertKeys(typeof(EditorCurveKey), Dict(Assert.Single((List<object?>)engine["atmCurve"]!)));
            AssertKeys(typeof(EditorCurveKey), Dict(Assert.Single((List<object?>)engine["velCurve"]!)));
            var flows = (List<object?>)part["power"]!;
            var solar = Dict(flows[0]);
            AssertKeys(typeof(EditorPowerFlow), solar);
            var panel = Dict(solar["panel"]);
            AssertKeys(typeof(EditorSolarPanel), panel);
            AssertKeys(typeof(EditorCurveKey), Dict(Assert.Single((List<object?>)panel["sunCurve"]!)));
            var ray = Dict(panel["sunRay"]);
            AssertKeys(typeof(EditorPanelSunRay), ray);
            Assert.Equal(0.25, ray["offset"]);
            Assert.Equal(-0.7, Dict(ray["origin"])["x"]);
            Assert.Equal(1.0, Dict(ray["pivotAxis"])["x"]);
            var collider = Dict(Assert.Single((List<object?>)part["colliders"]!));
            AssertKeys(typeof(PartShapeMesh), collider);
            Assert.Equal(8.0, Dict(collider["max"])["z"]);
            /* Four points of three 16-bit values and four faces of three, each as base64. */
            Assert.Equal(24, Convert.FromBase64String((string)collider["positions"]!).Length);
            Assert.Equal(24, Convert.FromBase64String((string)collider["indices"]!).Length);
            Assert.Null(Dict(flows[1])["panel"]);
            var chute = Dict(part["parachute"]);
            AssertKeys(typeof(EditorParachute), chute);
            Assert.Equal(650.0, chute["chuteMaxTemp"]);
            Assert.Equal(0.95, chute["safeMult"]);
            Assert.Equal(1.0, chute["machHeatMultBase"]);
            Assert.Equal(1.75, chute["machHeatMultScalar"]);
            Assert.Equal(1.5, chute["machHeatMultPow"]);
            Assert.Equal(1.0, chute["automateSafeDeploy"]);
            AssertKeys(typeof(EditorDragCube), Dict(chute["deployed"]));
            var opening = Dict(chute["opening"]);
            AssertKeys(typeof(EditorCanopyOpening), opening);
            Assert.Equal(1.97, opening["semiDeploySeconds"]);
            Assert.Equal(8.47, opening["deploySeconds"]);
            Assert.Equal(2.5, opening["curve"]);
            var canopies = (List<object?>)part["canopies"]!;
            Assert.Equal(2, canopies.Count);
            var canopy = Dict(canopies[0]);
            AssertKeys(typeof(EditorCanopy), canopy);
            Assert.Equal(336.5, canopy["openArea"]);
            Assert.Null(canopy["opensBelow"]);
            Assert.Equal(true, canopy["descendingOnly"]);
            /* One the game would not give figures for is still listed, with none. */
            Assert.All(Dict(canopies[1]).Values, Assert.Null);
        }

        [Fact]
        public void APartsInertiaIsWrittenWhole_AndNullWhereTheGameGaveNone()
        {
            Dictionary<string, object?> PartOf(object? inertia)
            {
                var part = FullPart();
                part["inertia"] = inertia;
                var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
                {
                    ["revision"] = 4,
                    ["rootPartId"] = "11",
                    ["aerodynamics"] = "stock",
                    ["parts"] = new List<object?> { part },
                })!;
                return Dict(Assert.Single((List<object?>)wire["parts"]!));
            }

            Assert.Equal(new List<double> { 0.4, 0.2, 0.4, 0, 0, 0.01 }, PartOf(new double[] { 0.4, 0.2, 0.4, 0, 0, 0.01 })["inertia"]);
            foreach (var incomplete in new object?[] { null, new double[] { 0.4, 0.2, 0.4 } })
            {
                var part = PartOf(incomplete);
                Assert.True(part.ContainsKey("inertia"));
                Assert.Null(part["inertia"]);
            }
        }

        [Fact]
        public void WhatShieldsAPartIsNullWhereItWasNotRead_AndAnEmptyListForAPartInTheOpen()
        {
            Dictionary<string, object?> PartOf(object? shieldedBy)
            {
                var part = FullPart();
                part["shieldedBy"] = shieldedBy;
                part["fairingPanels"] = null;
                part["engineModes"] = new Dictionary<string, object?> { ["selected"] = 1, ["other"] = null, ["switchesItself"] = true };
                part["shroud"] = new Dictionary<string, object?> { ["bareDragCube"] = null, ["belowPartId"] = "12", ["jettisonedByStage"] = true };
                var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
                {
                    ["revision"] = 4,
                    ["rootPartId"] = "11",
                    ["aerodynamics"] = "stock",
                    ["parts"] = new List<object?> { part },
                })!;
                return Dict(Assert.Single((List<object?>)wire["parts"]!));
            }

            var unread = PartOf(null);
            Assert.True(unread.ContainsKey("shieldedBy"));
            Assert.Null(unread["shieldedBy"]);
            Assert.True(unread.ContainsKey("fairingPanels"));
            Assert.Null(unread["fairingPanels"]);
            Assert.True(unread.ContainsKey("engineModes"));
            Assert.Null(unread["engineModes"]);
            Assert.True(unread.ContainsKey("shroud"));
            Assert.Null(unread["shroud"]);
            Assert.Empty((List<object?>)PartOf(new List<object?>())["shieldedBy"]!);
        }

        [Fact]
        public void APartsCollidersAreNullWhereTheyWereNotRead_AndAnEmptyListForAPartWithNothingSolid()
        {
            Dictionary<string, object?> PartOf(object? colliders)
            {
                var part = FullPart();
                part["colliders"] = colliders;
                var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
                {
                    ["revision"] = 4,
                    ["rootPartId"] = "11",
                    ["aerodynamics"] = "stock",
                    ["parts"] = new List<object?> { part },
                })!;
                return Dict(Assert.Single((List<object?>)wire["parts"]!));
            }

            var unread = PartOf(null);
            Assert.True(unread.ContainsKey("colliders"));
            Assert.Null(unread["colliders"]);
            Assert.Empty((List<object?>)PartOf(new List<object?>())["colliders"]!);
        }

        [Fact]
        public void APanelThatNamesNoPointToLookFromHasNoSunRay()
        {
            var part = FullPart();
            Dict(Dict(((List<object?>)part["power"]!)[0])["panel"]).Remove("sunRay");
            var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
            {
                ["revision"] = 4,
                ["rootPartId"] = "11",
                ["aerodynamics"] = "stock",
                ["parts"] = new List<object?> { part },
            })!;
            var panel = Dict(Dict(((List<object?>)Dict(Assert.Single((List<object?>)wire["parts"]!))["power"]!)[0])["panel"]);
            Assert.True(panel.ContainsKey("sunRay"));
            Assert.Null(panel["sunRay"]);
        }

        [Fact]
        public void AnEnginesGimbalPositionAndRestAreWritten_AndNullWhereNoGimbalTurnsIt()
        {
            Dictionary<string, object?> EngineOf(Dictionary<string, object?> part)
            {
                var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
                {
                    ["revision"] = 4,
                    ["rootPartId"] = "11",
                    ["aerodynamics"] = "stock",
                    ["parts"] = new List<object?> { part },
                })!;
                return Dict(Assert.Single((List<object?>)Dict(Assert.Single((List<object?>)wire["parts"]!))["engines"]!));
            }

            var turned = EngineOf(FullPart());
            Assert.Equal(-0.5, Dict(turned["gimbalPosition"])["y"]);
            Assert.Equal(-0.9, Dict(turned["restThrustPosition"])["y"]);
            Assert.Equal(0.6, Dict(turned["restThrustDirection"])["z"]);

            Assert.Equal(1.0, Dict(turned["gimbalAxisX"])["x"]);
            Assert.Equal(1.0, Dict(turned["gimbalAxisY"])["z"]);
            Assert.Equal(3.0, turned["gimbalRangeXPositive"]);
            Assert.Equal(2.5, turned["gimbalRangeXNegative"]);
            Assert.Equal(2.0, turned["gimbalRangeYPositive"]);
            Assert.Equal(1.5, turned["gimbalRangeYNegative"]);
            Assert.Equal(50.0, turned["gimbalLimiter"]);
            Assert.Equal(true, turned["gimbalLock"]);
            Assert.Equal(30.0, turned["gimbalResponseSpeed"]);

            var fields = new[]
            {
                "gimbalPosition", "restThrustPosition", "restThrustDirection", "gimbalAxisX", "gimbalAxisY",
                "gimbalRangeXPositive", "gimbalRangeXNegative", "gimbalRangeYPositive", "gimbalRangeYNegative",
                "gimbalLimiter", "gimbalLock", "gimbalResponseSpeed",
            };
            var unturned = FullPart();
            foreach (var field in fields)
            {
                Dict(Assert.Single((List<object?>)unturned["engines"]!))[field] = null;
            }

            var engine = EngineOf(unturned);
            foreach (var field in fields)
            {
                Assert.True(engine.ContainsKey(field));
                Assert.Null(engine[field]);
            }
        }

        [Fact]
        public void ACapsulesLiftRuleReachesTheWire_AndIsNullWhereTheCaptureCarriedNone()
        {
            Dictionary<string, object?> PartOf(Dictionary<string, object?> part)
            {
                var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
                {
                    ["revision"] = 4,
                    ["rootPartId"] = "11",
                    ["aerodynamics"] = "stock",
                    ["parts"] = new List<object?> { part },
                })!;
                return Dict(Assert.Single((List<object?>)wire["parts"]!));
            }

            var keys = new[] { "liftCurve", "omnidirectional", "perpendicularOnly", "disableBodyLift", "coveringPartId" };
            var written = PartOf(FullPart());
            Assert.Equal("12", written["bodyLiftProviderPartId"]);
            Assert.Equal(new object?[] { "CapsuleBottom", false, true, false, "12" }, keys.Select(k => Dict(written["liftingSurface"])[k]));

            var older = FullPart();
            older.Remove("bodyLiftProviderPartId");
            foreach (var key in keys)
            {
                Dict(older["liftingSurface"]).Remove(key);
            }

            var bare = PartOf(older);
            Assert.Null(bare["bodyLiftProviderPartId"]);
            Assert.All(keys, k => Assert.Null(Dict(bare["liftingSurface"])[k]));
        }

        [Fact]
        public void AThermalBlockMissingAFigureIsNoBlock_NeverZeros()
        {
            var part = FullPart();
            var thermal = Thermal();
            thermal.Remove("skinMassPerArea");
            part["thermal"] = thermal;
            var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
            {
                ["revision"] = 4,
                ["rootPartId"] = "11",
                ["aerodynamics"] = "stock",
                ["parts"] = new List<object?> { part },
            })!;

            Assert.Null(Dict(Assert.Single((List<object?>)wire["parts"]!))["thermal"]);
        }

        [Fact]
        public void AReactionWheelsTorqueIsWrittenInNewtonMetresWhereTheGameStatesKilonewtonMetres()
        {
            var wire = EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
            {
                ["revision"] = 4,
                ["rootPartId"] = "11",
                ["aerodynamics"] = "far",
                ["parts"] = new List<object?> { FullPart() },
            })!;

            var wheel = Dict(Dict(Assert.Single((List<object?>)wire["parts"]!))["reactionWheel"]);
            Assert.Equal(5000.0, wheel["pitchTorque"]);
            Assert.Equal(5000.0, wheel["yawTorque"]);
            Assert.Equal(5000.0, wheel["rollTorque"]);
        }

        [Fact]
        public void LaunchWireCarriesExactlyTheContractKeys()
        {
            var wire = EditorPhysicsViewProvider.BuildLaunchWire(Launch())!;

            AssertKeys(typeof(EditorLaunch), wire);
            AssertKeys(typeof(EditorAtmosphere), Dict(wire["atmosphere"]));
        }

        [Fact]
        public void FlightModelWireCarriesExactlyTheContractKeys_NamedForTheVessel()
        {
            var wire = EditorPhysicsViewProvider.BuildFlightModelWire(new Dictionary<string, object?>
            {
                ["vesselId"] = "abc",
                ["rootPartId"] = "11",
                ["aerodynamics"] = "stock",
                ["parts"] = new List<object?> { FullPart() },
                ["bodyName"] = "Kerbin",
                ["atmosphere"] = Launch()["atmosphere"],
            })!;

            AssertKeys(typeof(VesselFlightModel), wire);
            AssertKeys(typeof(EditorPartPhysics), Dict(Assert.Single((List<object?>)wire["parts"]!)));
            AssertKeys(typeof(EditorAtmosphere), Dict(wire["atmosphere"]));
            Assert.Equal("vessel:abc", Dict(wire["meta"])["source"]);
        }

        [Fact]
        public void NoVesselIsNoFlightModel()
        {
            Assert.Null(EditorPhysicsViewProvider.BuildFlightModelWire(null));
            Assert.Null(EditorPhysicsViewProvider.BuildFlightModelWire(new Dictionary<string, object?> { ["rootPartId"] = "11" }));
        }

        [Fact]
        public void NothingOpenIsNoPayload()
        {
            Assert.Null(EditorPhysicsViewProvider.BuildPhysicsWire(null));
            Assert.Null(EditorPhysicsViewProvider.BuildLaunchWire(null));
        }

        [Fact]
        public void ThePhysicsRevisionAndStageOrderSurviveTheRoundTrip()
        {
            var built = EditorPhysicsViewProvider.BuildPhysics(new Dictionary<string, object?>
            {
                ["revision"] = 9,
                ["rootPartId"] = "11",
                ["parts"] = new List<object?> { FullPart(), new Dictionary<string, object?> { ["id"] = "12" } },
            })!;

            Assert.Equal(9, built.Revision);
            Assert.Equal("stock", built.Aerodynamics);
            Assert.Equal(new[] { "11", "12" }, built.Parts.Select(p => p.Id).ToArray());
            // A part the capture gave no tolerance for has none, never 0.
            Assert.Equal(new double?[] { 12.0, null }, built.Parts.Select(p => p.CrashTolerance).ToArray());
            Assert.Equal(new[] { -1.0, -2.0 }, new[] { built.Parts[0].Engines[0].IspCurve[0].InTangent, built.Parts[0].Engines[0].IspCurve[0].OutTangent });
        }

        [Fact]
        public void APartsPowerRowsKeepTheirRatesPanelsAndCurvesThroughTheRoundTrip()
        {
            var built = EditorPhysicsViewProvider.BuildPhysics(new Dictionary<string, object?>
            {
                ["revision"] = 1,
                ["parts"] = new List<object?> { FullPart() },
            })!;
            var flows = Assert.Single(built.Parts).Power;

            Assert.Equal(new[] { "solarPanel", "command" }, flows.Select(f => f.Kind).ToArray());
            Assert.Equal(1.5, flows[0].Rate);
            Assert.True(flows[0].OnByDefault);
            Assert.Equal("cylindrical", flows[0].Panel!.Shape);
            Assert.Equal(1.36e10, Assert.Single(flows[0].Panel!.SunCurve).Time);
            Assert.Equal(1.36e10, flows[0].Panel!.RatedDistance);
            Assert.Equal(-0.5, flows[1].Rate);
            Assert.Null(flows[1].Panel);
        }

        [Fact]
        public void APartWithNoCubeAndNoModulesHasNoneOfThem()
        {
            var built = EditorPhysicsViewProvider.BuildPhysics(new Dictionary<string, object?>
            {
                ["revision"] = 1,
                ["parts"] = new List<object?> { new Dictionary<string, object?> { ["id"] = "12" } },
            })!;
            var part = Assert.Single(built.Parts);

            Assert.Null(part.DragCube);
            Assert.Null(part.LiftingSurface);
            Assert.Null(part.ReactionWheel);
            Assert.Null(part.Parachute);
            Assert.Null(part.Canopies);
            Assert.Empty(part.Engines);
            Assert.Empty(part.Power);
            Assert.Empty(part.Rcs);
            Assert.False(part.Decoupler);
        }

        [Fact]
        public void ThePartsDragModelReachesTheWireAndDefaultsToNone()
        {
            var raw = FullPart();
            raw["dragModel"] = "procedural";
            raw["dragCube"] = null;
            var bare = new Dictionary<string, object?> { ["id"] = "13" };

            var parts = (List<object?>)EditorPhysicsViewProvider.BuildPhysicsWire(new Dictionary<string, object?>
            {
                ["revision"] = 1,
                ["parts"] = new List<object?> { raw, bare },
            })!["parts"]!;

            Assert.Equal("procedural", Dict(parts[0])["dragModel"]);
            Assert.Equal("none", Dict(parts[1])["dragModel"]);
        }

        [Fact]
        public void ACubeWithoutSixValuesOnEveryFaceIsNoCube()
        {
            var raw = FullPart();
            var cube = Cube();
            cube["drag"] = new double[] { 0.5, 0.5, 0.5 };
            raw["dragCube"] = cube;

            var part = Assert.Single(EditorPhysicsViewProvider.BuildPhysics(new Dictionary<string, object?>
            {
                ["revision"] = 1,
                ["parts"] = new List<object?> { raw },
            })!.Parts);

            Assert.Null(part.DragCube);
        }

        [Fact]
        public void ABodyWithNoAirHasNoAtmosphere()
        {
            Assert.Null(EditorPhysicsViewProvider.BuildLaunch(Launch(air: false))!.Atmosphere);
        }

        [Fact]
        public void TheAtmosphereTableKeepsOnlyWholeRows()
        {
            var raw = Launch();
            var air = (Dictionary<string, object?>)raw["atmosphere"]!;
            air["temperature"] = new double[] { 300, 290 };

            var table = EditorPhysicsViewProvider.BuildLaunch(raw)!.Atmosphere!;

            Assert.Equal(2, table.Altitude.Count);
            Assert.Equal(2, table.Pressure.Count);
            Assert.Equal(2, table.Temperature.Count);
        }

        /* The producer builds each column as a list or an array depending on how it was read, and every shape must reach the wire. */
        [Fact]
        public void TheAtmosphereTableSurvivesBeingBuiltAsListsOrArrays()
        {
            var asLists = Launch();
            var air = (Dictionary<string, object?>)asLists["atmosphere"]!;
            air["altitude"] = new List<double> { 0, 1000, 2000 };
            air["pressure"] = new List<double> { 101.3, 89.9, 79.5 };
            air["temperature"] = new List<double> { 288, 281, 275 };
            var asArrays = Launch();
            var other = (Dictionary<string, object?>)asArrays["atmosphere"]!;
            other["altitude"] = new double[] { 0, 1000, 2000 };
            other["pressure"] = new double[] { 101.3, 89.9, 79.5 };
            other["temperature"] = new double[] { 288, 281, 275 };

            foreach (var raw in new[] { asLists, asArrays })
            {
                var table = EditorPhysicsViewProvider.BuildLaunch(raw)!.Atmosphere!;

                Assert.Equal(new double[] { 0, 1000, 2000 }, table.Altitude);
                Assert.Equal(new double[] { 288, 281, 275 }, table.Temperature);
            }
        }

        private static Dictionary<string, object?> Dict(object? value) => Assert.IsType<Dictionary<string, object?>>(value);

        private static void AssertKeys(Type type, Dictionary<string, object?> emitted)
        {
            var expected = type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .Select(p => char.ToLower(p.Name[0], CultureInfo.InvariantCulture) + p.Name.Substring(1))
                .OrderBy(k => k, StringComparer.Ordinal)
                .ToArray();
            Assert.Equal(expected, emitted.Keys.OrderBy(k => k, StringComparer.Ordinal).ToArray());
        }
    }
}
