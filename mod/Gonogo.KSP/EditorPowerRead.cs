using System;
using System.Collections.Generic;
using Expansions.Serenity;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// Reads what each part of the craft on the editor floor draws and makes in
    /// electric charge, as the rated figures of its modules' configs. The live
    /// readers of <c>KspHost</c> gate on a module's running state, which is idle
    /// in the editor, so the rates are read from the config fields instead.
    /// Main thread only.
    /// </summary>
    internal static class EditorPowerRead
    {
        private const string ElectricCharge = "ElectricCharge";

        public static List<object?> Rows(Part part)
        {
            var rows = new List<object?>();
            if (part.Modules == null)
            {
                return rows;
            }

            Collect(rows, "solar panel", () =>
            {
                foreach (var panel in part.Modules.GetModules<ModuleDeployableSolarPanel>())
                {
                    if (panel != null && ProducesCharge(panel.resourceName))
                    {
                        rows.Add(SolarPanel(part, panel));
                    }
                }
            });
            Collect(rows, "alternator", () =>
            {
                foreach (var alternator in part.Modules.GetModules<ModuleAlternator>())
                {
                    if (alternator == null)
                    {
                        continue;
                    }

                    var rating = HandlerRate(alternator.resHandler?.outputResources);
                    if (rating > 0.0)
                    {
                        var turning = !alternator.roboticRotorMode || RotorTurns(part);
                        rows.Add(Flow(alternator, "alternator", rating, turning, alternator.roboticRotorMode ? "rotor" : "engine"));
                    }
                }
            });
            Collect(rows, "generator", () =>
            {
                foreach (var generator in part.Modules.GetModules<ModuleGenerator>())
                {
                    if (generator == null)
                    {
                        continue;
                    }

                    var net = HandlerRate(generator.resHandler?.outputResources) - HandlerRate(generator.resHandler?.inputResources);
                    if (net != 0.0)
                    {
                        rows.Add(Flow(generator, "generator", net, generator.isAlwaysActive || generator.generatorIsActive, "constant"));
                    }
                }
            });
            Collect(rows, "converter", () =>
            {
                foreach (var converter in part.Modules.GetModules<BaseConverter>())
                {
                    if (converter == null)
                    {
                        continue;
                    }

                    var net = RatioRate(converter.outputList) - RatioRate(converter.inputList);
                    if (net != 0.0)
                    {
                        rows.Add(Flow(converter, "converter", net, converter.IsActivated, "constant"));
                    }
                }
            });
            Collect(rows, "command module", () =>
            {
                foreach (var command in part.Modules.GetModules<ModuleCommand>())
                {
                    AddDraw(rows, command, "command", HandlerRate(command.resHandler?.inputResources), true, "constant");
                }
            });
            Collect(rows, "reaction wheel", () =>
            {
                foreach (var wheel in part.Modules.GetModules<ModuleReactionWheel>())
                {
                    AddDraw(rows, wheel, "reactionWheel", HandlerRate(wheel.resHandler?.inputResources), true, "steering");
                }
            });
            Collect(rows, "light", () =>
            {
                foreach (var light in part.Modules.GetModules<ModuleLight>())
                {
                    if (light != null && light.useResources && light.resourceName == ElectricCharge)
                    {
                        AddDraw(rows, light, "light", light.resourceAmount, light.isOn, "constant");
                    }
                }
            });
            Collect(rows, "servo", () =>
            {
                foreach (var servo in part.Modules.GetModules<BaseServo>())
                {
                    if (servo != null)
                    {
                        AddServo(rows, servo);
                    }
                }
            });
            Collect(rows, "transmitter", () =>
            {
                foreach (var transmitter in part.Modules.GetModules<ModuleDataTransmitter>())
                {
                    if (transmitter != null && transmitter.packetInterval > 0f)
                    {
                        AddDraw(rows, transmitter, "transmitter", transmitter.packetResourceCost / transmitter.packetInterval, false, "transmission");
                    }
                }
            });
            return rows;
        }

        /*
         * The game draws baseResourceConsumptionRate * motorOutput * (velocity / referenceConsumptionVelocity)
         * / efficiency of the servo's input rate while the motor engages and moves. A rotor turns at its rpm
         * limit, in the units its reference velocity is given in. A hinge, piston or rotation servo moves only
         * when commanded and never faster than its traverse velocity, held between the part's traverse limits,
         * so its rating is the draw at that speed and its demand says so.
         */
        private static void AddServo(List<object?> rows, BaseServo servo)
        {
            var input = HandlerRate(servo.resHandler?.inputResources);
            if (input <= 0.0 || servo.efficiency <= 0f || servo.referenceConsumptionVelocity <= 0f)
            {
                return;
            }

            var output = servo.servoMotorSize * 0.01 * servo.maxMotorOutput * servo.servoMotorLimit * 0.01;
            var rotor = servo as ModuleRoboticServoRotor;
            var speed = rotor != null ? rotor.rpmLimit : TraverseSpeed(servo);
            var rate = input * servo.baseResourceConsumptionRate * output * (speed / servo.referenceConsumptionVelocity) / servo.efficiency;
            if (rate > 0.0)
            {
                rows.Add(Flow(servo, "servo", -rate, rotor != null && RotorTurns(servo.part), rotor != null ? "rotor" : "servoMotion"));
            }
        }

        private static float TraverseSpeed(BaseServo servo)
        {
            var set = servo switch
            {
                ModuleRoboticServoHinge hinge => hinge.traverseVelocity,
                ModuleRoboticServoPiston piston => piston.traverseVelocity,
                ModuleRoboticRotationServo rotation => rotation.traverseVelocity,
                _ => servo.referenceConsumptionVelocity,
            };
            return Mathf.Clamp(set, servo.traverseVelocityLimits.x, servo.traverseVelocityLimits.y);
        }

        /* A rotor turns as the craft starts when its motor is on and engaged and its torque limit is above nothing. */
        private static bool RotorTurns(Part part)
        {
            foreach (var rotor in part.Modules.GetModules<ModuleRoboticServoRotor>())
            {
                if (rotor != null && rotor.servoIsMotorized && rotor.servoMotorIsEngaged && rotor.servoMotorLimit > 0f)
                {
                    return true;
                }
            }

            return false;
        }

        private static void Collect(List<object?> rows, string what, Action read)
        {
            try
            {
                read();
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("editor.physics power read failed on a " + what + ", skipping", ex);
            }
        }

        private static bool ProducesCharge(string? resourceName) => string.IsNullOrEmpty(resourceName) || resourceName == ElectricCharge;

        private static void AddDraw(List<object?> rows, PartModule module, string kind, double rate, bool on, string demand)
        {
            if (rate > 0.0)
            {
                rows.Add(Flow(module, kind, -rate, on, demand));
            }
        }

        private static Dictionary<string, object?> Flow(PartModule module, string kind, double rate, bool on, string demand) => new Dictionary<string, object?>
        {
            ["module"] = module.GetType().Name,
            ["kind"] = kind,
            ["rate"] = rate,
            ["onByDefault"] = on,
            ["demand"] = demand,
            ["panel"] = null,
        };

        /* A panel that has no animation is always out; the rest are out once their deploy state says so. */
        private static Dictionary<string, object?> SolarPanel(Part part, ModuleDeployableSolarPanel panel)
        {
            var row = Flow(panel, "solarPanel", panel.chargeRate, !panel.useAnimation || panel.deployState == ModuleDeployablePart.DeployState.EXTENDED, "constant");
            var curve = new List<object?>();
            if (panel.useCurve && panel.powerCurve != null)
            {
                foreach (var key in panel.powerCurve.Curve.keys)
                {
                    curve.Add(new Dictionary<string, object?>
                    {
                        ["time"] = (double)key.time,
                        ["value"] = (double)key.value,
                        ["inTangent"] = (double)key.inTangent,
                        ["outTangent"] = (double)key.outTangent,
                    });
                }
            }

            row["panel"] = new Dictionary<string, object?>
            {
                ["shape"] = panel.panelType.ToString().ToLowerInvariant(),
                ["tracking"] = panel.isTracking && panel.trackingMode == ModuleDeployablePart.TrackingMode.SUN,
                ["normal"] = Normal(part, panel),
                ["sunCurve"] = curve,
                ["ratedDistance"] = PanelLight.RatedDistance(panel.useCurve, PhysicsGlobals.SolarLuminosity, PhysicsGlobals.SolarLuminosityAtHome),
                ["sunRay"] = SunRay(part, panel),
            };
            return row;
        }

        /* The point ModuleDeployableSolarPanel.CalculateTrackingLOS casts from, and the pivot that point rides on. */
        private static Dictionary<string, object?>? SunRay(Part part, ModuleDeployableSolarPanel panel)
        {
            var from = string.IsNullOrEmpty(panel.secondaryTransformName) ? null : part.FindModelTransform(panel.secondaryTransformName);
            if (from == null)
            {
                return null;
            }

            var pivot = panel.panelRotationTransform != null
                ? panel.panelRotationTransform
                : string.IsNullOrEmpty(panel.pivotName) ? null : part.FindModelTransform(panel.pivotName);
            var origin = part.transform.InverseTransformPoint(from.position);
            var ray = new Dictionary<string, object?>
            {
                ["origin"] = new double[] { origin.x, origin.y, origin.z },
                ["offset"] = (double)panel.raycastOffset,
                ["pivotOrigin"] = null,
                ["pivotAxis"] = null,
            };
            if (pivot != null)
            {
                var at = part.transform.InverseTransformPoint(pivot.position);
                var axis = part.transform.InverseTransformDirection(pivot.up).normalized;
                ray["pivotOrigin"] = new double[] { at.x, at.y, at.z };
                ray["pivotAxis"] = new double[] { axis.x, axis.y, axis.z };
            }
            return ray;
        }

        /* A flat panel faces along the forward axis of the transform the game measures the sun's angle against, a cylindrical one is turned about the part axis its alignment names. */
        private static double[] Normal(Part part, ModuleDeployableSolarPanel panel)
        {
            Vector3 axis;
            if (panel.panelType == ModuleDeployableSolarPanel.PanelType.CYLINDRICAL && panel.alignType != ModuleDeployablePart.PanelAlignType.PIVOT)
            {
                axis = panel.alignType == ModuleDeployablePart.PanelAlignType.X
                    ? part.partTransform.right
                    : panel.alignType == ModuleDeployablePart.PanelAlignType.Y ? part.partTransform.up : part.partTransform.forward;
            }
            else
            {
                var named = panel.useRaycastForTrackingDot ? panel.raycastTransformName : panel.pivotName;
                var transform = string.IsNullOrEmpty(named) ? null : part.FindModelTransform(named);
                axis = (transform ?? part.partTransform).forward;
            }

            var local = part.transform.InverseTransformDirection(axis).normalized;
            return new double[] { local.x, local.y, local.z };
        }

        private static double HandlerRate(List<ModuleResource>? resources)
        {
            var total = 0.0;
            if (resources != null)
            {
                foreach (var resource in resources)
                {
                    if (resource != null && resource.name == ElectricCharge)
                    {
                        total += resource.rate;
                    }
                }
            }

            return total;
        }

        private static double RatioRate(List<ResourceRatio>? ratios)
        {
            var total = 0.0;
            if (ratios != null)
            {
                foreach (var ratio in ratios)
                {
                    if (ratio.ResourceName == ElectricCharge)
                    {
                        total += ratio.Ratio;
                    }
                }
            }

            return total;
        }
    }
}
