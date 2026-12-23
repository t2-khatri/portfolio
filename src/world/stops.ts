// The seven places in the valley. x and z are where the robot stands to look at each one.
export type StopId = "robot" | "chest" | "willow" | "cinema" | "arcade" | "market" | "home";
export type Stop = { id: StopId; name: string; what: string; x: number; z: number; r: number };

export const stops: Stop[] = [
  { id: "robot", name: "The robot studio", what: "Maya and Arnold", x: -26, z: -7, r: 6 },
  { id: "chest", name: "The chest", what: "Unity environment", x: -37, z: 14, r: 5 },
  { id: "willow", name: "The willow pond", what: "3D short film", x: -11, z: -27, r: 6.5 },
  { id: "cinema", name: "The open air cinema", what: "Camera work", x: 13, z: -25, r: 6.5 },
  { id: "arcade", name: "The arcade", what: "Games I made", x: 29, z: -8, r: 6 },
  { id: "market", name: "The market", what: "Websites and tools", x: 15, z: 14, r: 7 },
  { id: "home", name: "My house", what: "About me and contact", x: -14, z: 14.5, r: 5.5 },
];
